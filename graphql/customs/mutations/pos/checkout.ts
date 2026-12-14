import { randomUUID } from "crypto";
import type { KeystoneContext } from "@keystone-6/core/types";
import {
  POS_CART_MAX_LINES,
  POS_MAX_PAYMENTS,
  POS_PAYMENT_METHOD,
  POS_PRODUCT_TYPE,
  POS_QTY_SCALE,
  POS_SHIFT_STATUS,
  type PosPaymentMethod,
} from "../../../../models/Pos/constants";
import { POS_PERMISSION } from "../../../../models/Pos/permissions";
import { ACTIVITY_EVENT } from "../../../../models/ActivityEvent/constants";
import { logActivity } from "../../../../utils/activity/logActivity";
import { isUniqueViolation } from "../../../../utils/store/orders";
import { authorizeAction, requireBranch, requirePosActor, requirePosPermission } from "../../../../utils/pos/actor";
import { assertPosWritable } from "../../../../utils/pos/app";
import { tracksStock } from "../../../../utils/pos/catalog";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import { priceLine, settlePayments, sumSale, type PaymentInput } from "../../../../utils/pos/money";
import { loadTicket, type PosTicket } from "../../../../utils/pos/tickets";

/**
 * posCheckout: one sale, all or nothing.
 *
 * 1. Same `clientUuid` already saved → return that sale (the register retried).
 * 2. Read the shift, the variants and their stock; price everything here (never trust the
 *    front's totals), check discounts and payments.
 * 3. ONE SQL statement with data-modifying CTEs: take the folio, insert sale, lines, payments,
 *    move stock and write the kárdex. Postgres runs a statement atomically, so a failure undoes
 *    all of it, folio included. No interactive transaction (see utils/store/orders.ts): one
 *    connection, one round trip.
 *
 * A product whose stock was never counted ("sin contar", `PosStock.countedAt` empty) sells
 * without the stock check; its quantity can go below zero until the first count.
 *
 * Two registers selling the last piece at the same time: the check in step 2 passes for both
 * and the second leaves the stock below zero, marked `needsReview` in the kárdex, instead of
 * failing a customer at the counter.
 *
 * Queries: actor 1, idempotency 1, shift 1, variants + stock 2 (parallel), statement 1, ticket 1.
 * The activity log only records sales with a supervisor-authorized discount.
 */

const typeDefs = `
  input PosCheckoutLineInput {
    variantId: ID!
    "Thousandths: 1 piece = 1000, 0.250 kg = 250."
    quantityMilli: Int!
    discountCents: Int
  }

  input PosCheckoutPaymentInput {
    method: String!
    amountCents: Int!
    reference: String
  }

  input PosCheckoutInput {
    "Created by the register once per sale and reused on every retry."
    clientUuid: String!
    shiftId: ID!
    lines: [PosCheckoutLineInput!]!
    payments: [PosCheckoutPaymentInput!]!
    "PIN of a supervisor when the discount goes over the cashier's cap."
    supervisorPin: String
  }
`;

const definition = `
  posCheckout(input: PosCheckoutInput!): PosTicket!
`;

type LineInput = { variantId: string; quantityMilli: number; discountCents?: number | null };
type CheckoutInput = {
  clientUuid: string;
  shiftId: string;
  lines: LineInput[];
  payments: Array<{ method: string; amountCents: number; reference?: string | null }>;
  supervisorPin?: string | null;
};

const UUID_RE = /^[0-9a-zA-Z-]{8,64}$/;
const METHODS = new Set<string>(Object.values(POS_PAYMENT_METHOD));
const MAX_QTY_MILLI = 1_000_000_000;

const CHECKOUT_SQL = `
WITH
lines AS (
  SELECT * FROM jsonb_to_recordset($1::jsonb) AS l(
    "id" text, "variant" text, "name" text, "sku" text, "unit" text,
    "quantityMilli" int, "unitPriceCents" int, "unitCostCents" int,
    "taxBps" int, "iepsBps" int, "discountCents" int, "taxCents" int, "lineTotalCents" int,
    "tracksStock" boolean
  )
),
pays AS (
  SELECT * FROM jsonb_to_recordset($2::jsonb) AS p(
    "id" text, "method" text, "amountCents" int, "changeCents" int, "reference" text
  )
),
stockin AS (
  SELECT * FROM jsonb_to_recordset($3::jsonb) AS s(
    "stockId" text, "movementId" text, "variant" text, "q" int, "unitCostCents" int
  )
),
folio AS (
  UPDATE "PosBranch" SET "nextFolio" = "nextFolio" + 1
  WHERE "id" = $4::text AND "company" = $5::text
  RETURNING "folioSeries" || '-' || lpad(("nextFolio" - 1)::text, 6, '0') AS "folio"
),
sale AS (
  INSERT INTO "PosSale" (
    "id", "company", "folio", "clientUuid", "status",
    "subtotalCents", "taxCents", "discountCents", "totalCents", "changeCents",
    "branch", "register", "shift", "staff", "authorizedBy"
  )
  SELECT $6::text, $5::text, folio."folio", $7::text, 'paid',
    $8::int, $9::int, $10::int, $11::int, $12::int,
    $4::text, $13::text, $14::text, $15::text, $16::text
  FROM folio
  RETURNING "id", "folio", "createdAt"
),
items AS (
  INSERT INTO "PosSaleItem" (
    "id", "company", "sale", "variant", "name", "sku", "unit",
    "quantityMilli", "unitPriceCents", "unitCostCents", "taxBps", "iepsBps",
    "discountCents", "taxCents", "lineTotalCents"
  )
  SELECT l."id", $5::text, sale."id", l."variant", l."name", l."sku", l."unit",
    l."quantityMilli", l."unitPriceCents", l."unitCostCents", l."taxBps", l."iepsBps",
    l."discountCents", l."taxCents", l."lineTotalCents"
  FROM lines l CROSS JOIN sale
  RETURNING 1
),
payments AS (
  INSERT INTO "PosPayment" ("id", "company", "sale", "shift", "method", "amountCents", "changeCents", "reference")
  SELECT p."id", $5::text, sale."id", $14::text, p."method", p."amountCents", p."changeCents", COALESCE(p."reference", '')
  FROM pays p CROSS JOIN sale
  RETURNING 1
),
stock AS (
  INSERT INTO "PosStock" ("id", "company", "variant", "branch", "quantityMilli", "minMilli", "updatedAt")
  SELECT s."stockId", $5::text, s."variant", $4::text, -s."q", 0, now()
  FROM stockin s CROSS JOIN sale
  ON CONFLICT ("variant", "branch") DO UPDATE
    SET "quantityMilli" = "PosStock"."quantityMilli" + EXCLUDED."quantityMilli", "updatedAt" = now()
  RETURNING "variant", "quantityMilli", "countedAt"
),
movements AS (
  INSERT INTO "PosStockMovement" (
    "id", "company", "type", "quantityMilli", "resultingMilli", "unitCostCents", "needsReview",
    "variant", "branch", "staff", "authorizedBy", "sale"
  )
  SELECT s."movementId", $5::text, 'sale', -s."q", st."quantityMilli", s."unitCostCents", st."quantityMilli" < 0 AND st."countedAt" IS NOT NULL,
    s."variant", $4::text, $15::text, $16::text, sale."id"
  FROM stockin s JOIN stock st ON st."variant" = s."variant" CROSS JOIN sale
  RETURNING 1
)
SELECT sale."id", sale."folio", sale."createdAt",
  (SELECT count(*)::int FROM items) AS "itemCount",
  (SELECT count(*)::int FROM payments) AS "paymentCount"
FROM sale
`;

function validateInput(input: CheckoutInput): void {
  if (!input || typeof input.clientUuid !== "string" || !UUID_RE.test(input.clientUuid)) {
    throw posRuleError("Venta sin identificador. Vuelve a intentar el cobro.", "bad_uuid");
  }
  if (!Array.isArray(input.lines) || input.lines.length === 0) throw posRuleError("El carrito está vacío.", "empty");
  if (input.lines.length > POS_CART_MAX_LINES) {
    throw posRuleError(`Una venta admite hasta ${POS_CART_MAX_LINES} partidas.`, "too_many_lines");
  }
  if (!Array.isArray(input.payments) || input.payments.length > POS_MAX_PAYMENTS) {
    throw posRuleError(`Una venta admite hasta ${POS_MAX_PAYMENTS} pagos.`, "too_many_payments");
  }
  for (const line of input.lines) {
    if (!Number.isInteger(line.quantityMilli) || line.quantityMilli <= 0 || line.quantityMilli > MAX_QTY_MILLI) {
      throw posRuleError("Hay una cantidad no válida en el carrito.", "bad_quantity");
    }
    if (line.discountCents != null && (!Number.isInteger(line.discountCents) || line.discountCents < 0)) {
      throw posRuleError("Hay un descuento no válido en el carrito.", "bad_discount");
    }
  }
  for (const p of input.payments) {
    if (!METHODS.has(p.method)) throw posRuleError("Forma de pago no válida.", "bad_method");
  }
}

const resolver = {
  posCheckout: async (_root: unknown, { input }: { input: CheckoutInput }, context: KeystoneContext): Promise<PosTicket> => {
    validateInput(input);
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.SALE_CREATE, "Tu rol no puede vender.");
    if (!actor.staffId) throw posRuleError("Da de alta tu usuario en Personal para vender.", "no_staff");
    await assertPosWritable(context, actor.companyId);
    const prisma = posPrisma(context);

    // 1. Retry of a sale that already went through.
    const existing = await loadTicket(prisma, actor.companyId, { clientUuid: input.clientUuid });
    if (existing) return existing;

    // 2. Shift, variants and stock.
    const shift = unwrap(
      await prisma.posShift.findFirst({
        where: { id: input.shiftId, companyId: actor.companyId },
        select: { id: true, status: true, staffId: true, registerId: true, branchId: true },
      }),
    ) as { id: string; status: string; staffId: string | null; registerId: string | null; branchId: string | null } | null;
    if (!shift || !shift.branchId || !shift.registerId) throw posRuleError("No encontramos el turno de esta caja.", "no_shift");
    if (shift.status !== POS_SHIFT_STATUS.OPEN) throw posRuleError("El turno ya se cerró. Abre uno nuevo para vender.", "shift_closed");
    if (shift.staffId !== actor.staffId && !actor.permissions.has(POS_PERMISSION.SHIFT_MANAGE_ANY)) {
      throw posRuleError("Este turno es de otra persona. Abre el tuyo para vender.", "not_your_shift");
    }
    requireBranch(actor, shift.branchId);
    const branchId = shift.branchId;

    const variantIds = [...new Set(input.lines.map((l) => l.variantId))];
    const [variants, stockRows] = await Promise.all([
      prisma.posVariant.findMany({
        where: { id: { in: variantIds }, companyId: actor.companyId },
        select: {
          id: true,
          title: true,
          sku: true,
          priceCents: true,
          costCents: true,
          isActive: true,
          product: { select: { name: true, unit: true, type: true, taxBps: true, iepsBps: true, sellWithoutStock: true, isActive: true } },
        },
      }),
      prisma.posStock.findMany({
        where: { companyId: actor.companyId, branchId, variantId: { in: variantIds } },
        select: { id: true, variantId: true, quantityMilli: true, countedAt: true },
      }),
    ]);
    const variantById = new Map<string, any>((unwrap(variants) as any[]).map((v) => [v.id, v]));
    const stockByVariant = new Map<string, { id: string; quantityMilli: number; counted: boolean }>(
      (unwrap(stockRows) as any[]).map((s) => [s.variantId, { id: s.id, quantityMilli: s.quantityMilli, counted: !!s.countedAt }]),
    );

    const saleId = randomUUID();
    const pricedLines = input.lines.map((line, index) => {
      const variant = variantById.get(line.variantId);
      if (!variant || !variant.isActive || !variant.product?.isActive) {
        throw posRuleError("Un producto del carrito ya no está a la venta. Quítalo y vuelve a cobrar.", "inactive");
      }
      const product = variant.product;
      if (product.type !== POS_PRODUCT_TYPE.BULK && line.quantityMilli % POS_QTY_SCALE !== 0) {
        throw posRuleError(`«${product.name}» se vende por pieza: usa cantidades enteras.`, "fraction");
      }
      const priced = priceLine({
        unitPriceCents: variant.priceCents,
        quantityMilli: line.quantityMilli,
        discountCents: line.discountCents ?? 0,
        vatBps: product.taxBps ?? 0,
        iepsBps: product.iepsBps ?? 0,
      });
      const name = variant.title ? `${product.name} ${variant.title}` : product.name;
      return {
        id: `${saleId}:${String(index).padStart(3, "0")}`,
        variant: variant.id,
        name,
        sku: variant.sku ?? "",
        unit: product.unit ?? "",
        quantityMilli: line.quantityMilli,
        unitPriceCents: variant.priceCents,
        unitCostCents: variant.costCents ?? 0,
        taxBps: product.taxBps ?? 0,
        iepsBps: product.iepsBps ?? 0,
        discountCents: priced.discountCents,
        taxCents: priced.taxCents,
        lineTotalCents: priced.lineTotalCents,
        tracksStock: tracksStock(product.type),
        grossCents: priced.grossCents,
        sellWithoutStock: !!product.sellWithoutStock,
      };
    });

    // Stock check (one row per variant, lines of the same variant added up).
    const needed = new Map<string, { q: number; cost: number; name: string; sellWithoutStock: boolean }>();
    for (const line of pricedLines) {
      if (!line.tracksStock) continue;
      const prev = needed.get(line.variant);
      needed.set(line.variant, {
        q: (prev?.q ?? 0) + line.quantityMilli,
        cost: line.unitCostCents,
        name: line.name,
        sellWithoutStock: line.sellWithoutStock,
      });
    }
    for (const [variantId, need] of needed) {
      const row = stockByVariant.get(variantId);
      // "Sin contar" (no row yet, or never counted): sell and let the count fix it later.
      if (!row?.counted) continue;
      if (!need.sellWithoutStock && row.quantityMilli < need.q) {
        throw posRuleError(`No hay existencia suficiente de «${need.name}».`, "no_stock");
      }
    }

    // Discounts: within the cashier's cap, or a supervisor PIN. The cap applies to each line (as
    // the register shows it), not to the whole sale: measured on the total, 20 % on one line of a
    // bigger cart would pass under a 10 % cap. The largest line also bounds the sale's average.
    const totals = sumSale(pricedLines.map((l) => ({ grossCents: l.grossCents, discountCents: l.discountCents, lineTotalCents: l.lineTotalCents, taxCents: l.taxCents })));
    let authorizedById: string | null = null;
    if (totals.discountCents > 0) {
      const discounted = pricedLines.filter((l) => l.discountCents > 0);
      // Exact comparison, same as the register's line dialog (discount × 100 > cap × gross).
      const overCap = (cap: number) => discounted.some((l) => l.grossCents <= 0 || l.discountCents * 100 > cap * l.grossCents);
      const pct = Math.max(...discounted.map((l) => (l.grossCents > 0 ? Math.ceil((l.discountCents * 100) / l.grossCents) : 100)));
      const withinCap = actor.permissions.has(POS_PERMISSION.SALE_DISCOUNT) && !overCap(actor.maxDiscountPercent);
      authorizedById = await authorizeAction(
        context,
        actor,
        POS_PERMISSION.SALE_DISCOUNT,
        input.supervisorPin,
        `El descuento (${pct} %) pasa de tu tope. Pide el PIN de un gerente.`,
        { actorAllowed: withinCap, minDiscountPercent: pct },
      );
    }

    const settled = settlePayments(
      totals.totalCents,
      input.payments.map((p) => ({ method: p.method as PosPaymentMethod, amountCents: p.amountCents, reference: p.reference?.slice(0, 120) ?? null })) as PaymentInput[],
    );
    if ("error" in settled) throw posRuleError(settled.error, "payments");

    // 3. The statement.
    const linesJson = pricedLines.map(({ grossCents: _g, sellWithoutStock: _s, ...rest }) => rest);
    const paysJson = settled.payments.map((p, i) => ({
      id: `${saleId}:p${i}`,
      method: p.method,
      amountCents: p.amountCents,
      changeCents: p.changeCents,
      reference: p.reference ?? "",
    }));
    const stockJson = [...needed.entries()].map(([variant, need]) => ({
      stockId: stockByVariant.get(variant)?.id ?? randomUUID(),
      movementId: randomUUID(),
      variant,
      q: need.q,
      unitCostCents: need.cost,
    }));

    const result = await prisma.$queryRawUnsafe(
      CHECKOUT_SQL,
      JSON.stringify(linesJson),
      JSON.stringify(paysJson),
      JSON.stringify(stockJson),
      branchId,
      actor.companyId,
      saleId,
      input.clientUuid,
      totals.subtotalCents,
      totals.taxCents,
      totals.discountCents,
      totals.totalCents,
      settled.changeCents,
      shift.registerId,
      shift.id,
      actor.staffId,
      authorizedById,
    );
    if (result instanceof Error) {
      if (isUniqueViolation(result)) {
        // The same sale arrived twice at the same time: the other request saved it.
        const again = await loadTicket(prisma, actor.companyId, { clientUuid: input.clientUuid });
        if (again) return again;
      }
      console.error("[posCheckout]", result);
      throw posRuleError("No pudimos guardar la venta. Intenta de nuevo; no se cobró dos veces.", "db");
    }
    const row = (result as any[])[0];
    if (!row) throw posRuleError("La sucursal de este turno ya no existe.", "no_branch");

    if (authorizedById) {
      void logActivity(context, {
        type: ACTIVITY_EVENT.POS_DISCOUNT_AUTHORIZED,
        summary: `Descuento autorizado en la venta ${row.folio}`,
        entityType: "PosSale",
        entityId: saleId,
        metadata: { discountCents: totals.discountCents, staffId: actor.staffId, authorizedById },
      });
    }

    const ticket = await loadTicket(prisma, actor.companyId, { id: saleId });
    if (!ticket) throw posRuleError("La venta se guardó pero no pudimos leerla. Búscala en Ventas.", "reload");
    return ticket;
  },
};

export default { typeDefs, definition, resolver };
