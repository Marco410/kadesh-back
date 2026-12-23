import { randomUUID } from "crypto";
import type { KeystoneContext } from "@keystone-6/core/types";
import { logPosActivity, mxn } from "./activity";
import {
  POS_ACTIVITY,
  POS_CARD_CHARGE_OPEN,
  POS_CARD_CHARGE_STATUS,
  POS_CART_MAX_LINES,
  POS_DEFAULT_TIME_ZONE,
  POS_MAX_PAYMENTS,
  POS_PAYMENT_METHOD,
  POS_PRODUCT_TYPE,
  POS_QTY_SCALE,
  POS_SHIFT_STATUS,
  POS_VAT_MODE,
  type PosPaymentMethod,
} from "../../models/Pos/constants";
import { POS_PERMISSION } from "../../models/Pos/permissions";
import { ACTIVITY_EVENT } from "../../models/ActivityEvent/constants";
import { logActivity } from "../activity/logActivity";
import { isUniqueViolation } from "../store/orders";
import { authorizeAction, requireBranch, type PosActor } from "./actor";
import { tracksStock } from "./catalog";
import { posPrisma, posRuleError, unwrap } from "./errors";
import { assertMethodsEnabled, PAYMENT_METHODS_SELECT, type PaymentMethodSettings } from "./paymentMethods";
import { formatPosMoney, priceLine, settlePayments, sumSale, type PaymentInput } from "./money";
import { loadTicket, type PosTicket } from "./tickets";
import { LOYALTY_PROGRAM_SELECT, rewardDiscounts, rewardError, rewardVariantName, type LoyaltyProgramRow } from "./loyalty";
import { localToday } from "./time";

/**
 * The sale, in two steps, shared by `posCheckout` and the card terminal (posCardCharge):
 *
 * - `prepareCheckout` reads and checks everything (shift, prices, stock, discounts, credit,
 *   loyalty, payments) and gives the priced sale, ready to save. It writes nothing.
 * - `commitCheckout` saves it in ONE SQL statement with data-modifying CTEs: the folio, the sale,
 *   its lines and payments, stock and kárdex, the customer's credit and the loyalty card. Postgres
 *   runs a statement atomically, so a failure undoes all of it, folio included. Idempotent by
 *   `clientUuid` (and by the sale id made in the first step).
 *
 * `posCheckout` does both at once. A card charged on a terminal prepares when "Cobrar" is
 * pressed, keeps the result in `PosCardCharge.checkout`, and commits only when the terminal
 * approves, with `force`: the money was already taken, so the sale is saved even if the
 * customer's credit or reward changed meanwhile (both were checked when the charge started).
 *
 * See graphql/customs/mutations/pos/checkout.ts for the rules (fiado, loyalty, uncounted stock,
 * two registers selling the last piece).
 */

export type CheckoutLineInput = { variantId: string; quantityMilli: number; discountCents?: number | null; unitPriceCents?: number | null };
export type CheckoutInput = {
  clientUuid: string;
  shiftId: string;
  lines: CheckoutLineInput[];
  payments: Array<{ method: string; amountCents: number; reference?: string | null }>;
  customerId?: string | null;
  redeemReward?: boolean | null;
  supervisorPin?: string | null;
};

/** A payment row of the statement. The provider fields are filled only for a terminal charge. */
export type PreparedPayment = {
  id: string;
  method: string;
  amountCents: number;
  changeCents: number;
  reference: string;
  provider?: string | null;
  providerOrderId?: string | null;
  providerPaymentId?: string | null;
  providerStatus?: string | null;
  cardLast4?: string | null;
  cardBrand?: string | null;
  authorizationCode?: string | null;
  providerResponse?: unknown;
};

/** Everything the statement needs. Plain JSON: a card charge keeps it until the terminal answers. */
export type PreparedCheckout = {
  version: 1;
  companyId: string;
  saleId: string;
  clientUuid: string;
  branchId: string;
  registerId: string;
  shiftId: string;
  who: { userId: string | null; staffId: string; staffName: string };
  totals: { subtotalCents: number; taxCents: number; discountCents: number; totalCents: number };
  changeCents: number;
  lines: Array<Record<string, unknown>>;
  payments: PreparedPayment[];
  stock: Array<{ stockId: string; movementId: string; variant: string; q: number; unitCostCents: number }>;
  authorizedById: string | null;
  customerId: string | null;
  customerName: string | null;
  creditCents: number;
  allowOverLimit: boolean;
  accountMovementId: string;
  creditAuthorizedById: string | null;
  cardId: string | null;
  stampsRequired: number;
  stamp: boolean;
  today: string;
  redeem: boolean;
};

const UUID_RE = /^[0-9a-zA-Z-]{8,64}$/;
const METHODS = new Set<string>(Object.values(POS_PAYMENT_METHOD));
const MAX_QTY_MILLI = 1_000_000_000;

export const CHECKOUT_SQL = `
WITH
lines AS (
  SELECT * FROM jsonb_to_recordset($1::jsonb) AS l(
    "id" text, "variant" text, "name" text, "sku" text, "unit" text,
    "quantityMilli" int, "unitPriceCents" int, "unitCostCents" int,
    "taxBps" int, "iepsBps" int, "discountCents" int, "taxCents" int, "lineTotalCents" int,
    "tracksStock" boolean, "iepsCents" int, "vatExempt" boolean
  )
),
pays AS (
  SELECT * FROM jsonb_to_recordset($2::jsonb) AS p(
    "id" text, "method" text, "amountCents" int, "changeCents" int, "reference" text,
    "provider" text, "providerOrderId" text, "providerPaymentId" text, "providerStatus" text,
    "cardLast4" text, "cardBrand" text, "authorizationCode" text, "providerResponse" jsonb
  )
),
stockin AS (
  SELECT * FROM jsonb_to_recordset($3::jsonb) AS s(
    "stockId" text, "movementId" text, "variant" text, "q" int, "unitCostCents" int
  )
),
-- The shift must still be open: FOR SHARE waits for a close in progress (it takes FOR UPDATE)
-- and then sees it closed, so no sale lands in a shift whose cut is already counted.
lockshift AS (
  SELECT "id" FROM "PosShift"
  WHERE "id" = $14::text AND "company" = $5::text AND "status" = 'open'
  FOR SHARE
),
lockcust AS (
  SELECT "id", "balanceCents", "creditLimitCents", "isActive" FROM "PosCustomer"
  WHERE $18::int > 0 AND "id" = $17::text AND "company" = $5::text
  FOR UPDATE
),
lockcard AS (
  SELECT "id", "rewardsAvailable", "isActive" FROM "PosLoyaltyCard"
  WHERE $26::boolean AND "id" = $22::text AND "company" = $5::text
  FOR UPDATE
),
-- Everything that can refuse the sale, decided once on the locked rows: no write below happens
-- unless all of it holds, so a refused sale leaves no charge, stamp or used reward behind.
-- $27 (a card the terminal already charged): the money was taken, so the sale is saved whatever
-- happened meanwhile; credit and reward were checked when the charge started.
gate AS (
  SELECT 1 AS "ok"
  WHERE EXISTS (SELECT 1 FROM "PosBranch" b WHERE b."id" = $4::text AND b."company" = $5::text)
    AND ($27::boolean OR EXISTS (SELECT 1 FROM lockshift))
    AND ($18::int = 0 OR $27::boolean OR EXISTS (
      SELECT 1 FROM lockcust c WHERE c."isActive" AND ($19::boolean OR c."balanceCents" + $18::int <= c."creditLimitCents")
    ))
    AND (NOT $26::boolean OR $27::boolean OR EXISTS (SELECT 1 FROM lockcard k WHERE k."isActive" AND k."rewardsAvailable" > 0))
),
credit AS (
  UPDATE "PosCustomer"
  SET "balanceCents" = "balanceCents" + $18::int, "updatedAt" = now()
  WHERE $18::int > 0 AND "id" = $17::text AND "company" = $5::text AND EXISTS (SELECT 1 FROM gate)
  RETURNING "id", "balanceCents"
),
card AS (
  UPDATE "PosLoyaltyCard" c
  SET
    "stamps" = CASE WHEN $24::boolean AND c."lastStampDay" IS DISTINCT FROM $25::text
      THEN (CASE WHEN c."stamps" + 1 >= $23::int THEN 0 ELSE c."stamps" + 1 END) ELSE c."stamps" END,
    "rewardsAvailable" = GREATEST(0, c."rewardsAvailable" - (CASE WHEN $26::boolean THEN 1 ELSE 0 END))
      + (CASE WHEN $24::boolean AND c."lastStampDay" IS DISTINCT FROM $25::text AND c."stamps" + 1 >= $23::int THEN 1 ELSE 0 END),
    "rewardsRedeemed" = c."rewardsRedeemed" + (CASE WHEN $26::boolean THEN 1 ELSE 0 END),
    "lifetimeStamps" = c."lifetimeStamps" + (CASE WHEN $24::boolean AND c."lastStampDay" IS DISTINCT FROM $25::text THEN 1 ELSE 0 END),
    "lastStampSale" = CASE WHEN $24::boolean AND c."lastStampDay" IS DISTINCT FROM $25::text THEN $6::text ELSE c."lastStampSale" END,
    "lastStampDay" = CASE WHEN $24::boolean AND c."lastStampDay" IS DISTINCT FROM $25::text THEN $25::text ELSE c."lastStampDay" END,
    "updatedAt" = now()
  WHERE ($24::boolean OR $26::boolean) AND c."id" = $22::text AND c."company" = $5::text AND c."isActive"
    AND EXISTS (SELECT 1 FROM gate)
  RETURNING c."id", c."stamps", c."rewardsAvailable",
    (c."lastStampSale" IS NOT DISTINCT FROM $6::text) AS "stamped"
),
folio AS (
  UPDATE "PosBranch" SET "nextFolio" = "nextFolio" + 1
  WHERE "id" = $4::text AND "company" = $5::text AND EXISTS (SELECT 1 FROM gate)
  RETURNING "folioSeries" || '-' || lpad(("nextFolio" - 1)::text, 6, '0') AS "folio"
),
sale AS (
  INSERT INTO "PosSale" (
    "id", "company", "folio", "clientUuid", "status",
    "subtotalCents", "taxCents", "discountCents", "totalCents", "changeCents",
    "branch", "register", "shift", "staff", "authorizedBy", "customer", "loyaltyRedeemed", "iepsCents"
  )
  SELECT $6::text, $5::text, folio."folio", $7::text, 'paid',
    $8::int, $9::int, $10::int, $11::int, $12::int,
    $4::text, $13::text, $14::text, $15::text, $16::text, $17::text, $26::boolean,
    -- Sales prepared before IEPS was kept apart (a charge waiting at the terminal) carry none.
    (SELECT COALESCE(sum(COALESCE(l."iepsCents", 0)), 0)::int FROM lines l)
  FROM folio
  RETURNING "id", "folio", "createdAt"
),
items AS (
  INSERT INTO "PosSaleItem" (
    "id", "company", "sale", "variant", "name", "sku", "unit",
    "quantityMilli", "unitPriceCents", "unitCostCents", "taxBps", "iepsBps",
    "discountCents", "taxCents", "lineTotalCents", "iepsCents", "vatExempt"
  )
  SELECT l."id", $5::text, sale."id", l."variant", l."name", l."sku", l."unit",
    l."quantityMilli", l."unitPriceCents", l."unitCostCents", l."taxBps", l."iepsBps",
    l."discountCents", l."taxCents", l."lineTotalCents", COALESCE(l."iepsCents", 0), COALESCE(l."vatExempt", false)
  FROM lines l CROSS JOIN sale
  RETURNING 1
),
payments AS (
  INSERT INTO "PosPayment" (
    "id", "company", "sale", "shift", "method", "amountCents", "changeCents", "reference",
    "provider", "providerOrderId", "providerPaymentId", "providerStatus", "cardLast4", "cardBrand",
    "authorizationCode", "providerResponse"
  )
  SELECT p."id", $5::text, sale."id", $14::text, p."method", p."amountCents", p."changeCents", COALESCE(p."reference", ''),
    p."provider", p."providerOrderId", p."providerPaymentId", p."providerStatus", p."cardLast4", p."cardBrand",
    p."authorizationCode", p."providerResponse"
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
),
account AS (
  INSERT INTO "PosCustomerMovement" (
    "id", "company", "customer", "type", "amountCents", "resultingBalanceCents",
    "sale", "shift", "branch", "staff", "authorizedBy"
  )
  SELECT $20::text, $5::text, credit."id", 'sale', $18::int, credit."balanceCents",
    sale."id", $14::text, $4::text, $15::text, $21::text
  FROM credit CROSS JOIN sale
  RETURNING 1
),
loyalty AS (
  INSERT INTO "PosLoyaltyEvent" (
    "id", "company", "card", "type", "stampsDelta", "rewardsDelta",
    "resultingStamps", "resultingRewards", "sale", "branch", "staff"
  )
  SELECT gen_random_uuid()::text, $5::text, card."id", e."type", e."sd", e."rd",
    card."stamps", card."rewardsAvailable", sale."id", $4::text, $15::text
  FROM card CROSS JOIN sale
  CROSS JOIN LATERAL (VALUES
    ('redeemed', 0, -1, $26::boolean),
    ('stamp', 1, CASE WHEN card."stamped" AND card."stamps" = 0 THEN 1 ELSE 0 END, card."stamped")
  ) AS e("type", "sd", "rd", "on")
  WHERE e."on"
  RETURNING 1
)
SELECT sale."id", sale."folio", sale."createdAt",
  (SELECT count(*)::int FROM items) AS "itemCount",
  (SELECT count(*)::int FROM payments) AS "paymentCount",
  (SELECT count(*)::int FROM account) AS "accountCount"
FROM sale
`;

export function validateCheckoutInput(input: CheckoutInput): void {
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

/**
 * Reads and checks the sale; writes nothing. With `forCardCharge`, the caller sends the card part
 * to the terminal and saves the sale later (the open-charge check is the caller's).
 *
 * Queries: shift 1, variants + stock + tax settings (+ customer, card, open card charge) in
 * parallel; a PIN 1.
 */
export async function prepareCheckout(
  context: KeystoneContext,
  actor: PosActor,
  input: CheckoutInput,
  options: { forCardCharge?: boolean } = {},
): Promise<PreparedCheckout> {
  if (!actor.staffId) throw posRuleError("Da de alta tu usuario en Personal para vender.", "no_staff");
  const prisma = posPrisma(context);
  // 2. Shift, variants and stock.
  const shift = unwrap(
    await prisma.posShift.findFirst({
      where: { id: input.shiftId, companyId: actor.companyId },
      select: { id: true, status: true, staffId: true, registerId: true, branchId: true, branch: { select: { timeZone: true } } },
    }),
  ) as {
    id: string;
    status: string;
    staffId: string | null;
    registerId: string | null;
    branchId: string | null;
    branch: { timeZone: string | null } | null;
  } | null;
  if (!shift || !shift.branchId || !shift.registerId) throw posRuleError("No encontramos el turno de esta caja.", "no_shift");
  if (shift.status !== POS_SHIFT_STATUS.OPEN) throw posRuleError("El turno ya se cerró. Abre uno nuevo para vender.", "shift_closed");
  if (shift.staffId !== actor.staffId && !actor.permissions.has(POS_PERMISSION.SHIFT_MANAGE_ANY)) {
    throw posRuleError("Este turno es de otra persona. Abre el tuyo para vender.", "not_your_shift");
  }
  requireBranch(actor, shift.branchId);
  const branchId = shift.branchId;

  const variantIds = [...new Set(input.lines.map((l) => l.variantId))];
  const customerId = input.customerId || null;
  const [variants, stockRows, customerRow, cardRow, openCharge, taxRow] = await Promise.all([
    prisma.posVariant.findMany({
      where: { id: { in: variantIds }, companyId: actor.companyId },
      select: {
        id: true,
        title: true,
        sku: true,
        priceCents: true,
        costCents: true,
        isActive: true,
        product: { select: { name: true, unit: true, type: true, taxBps: true, iepsBps: true, vatExempt: true, sellWithoutStock: true, isActive: true } },
      },
    }),
    prisma.posStock.findMany({
      where: { companyId: actor.companyId, branchId, variantId: { in: variantIds } },
      select: { id: true, variantId: true, quantityMilli: true, countedAt: true },
    }),
    customerId
      ? prisma.posCustomer.findFirst({
          where: { id: customerId, companyId: actor.companyId },
          select: { id: true, name: true, isActive: true, balanceCents: true, creditLimitCents: true },
        })
      : Promise.resolve(null),
    customerId
      ? prisma.posLoyaltyCard.findFirst({
          where: { customerId, companyId: actor.companyId },
          select: { id: true, isActive: true, rewardsAvailable: true, program: { select: LOYALTY_PROGRAM_SELECT } },
        })
      : Promise.resolve(null),
    // A card charge of this same sale is still at the terminal (or charged): saving the sale
    // another way now would charge the customer twice.
    options.forCardCharge
      ? Promise.resolve(null)
      : prisma.posCardCharge.findFirst({
          where: { companyId: actor.companyId, clientUuid: input.clientUuid, status: { in: [...POS_CARD_CHARGE_OPEN, POS_CARD_CHARGE_STATUS.REVIEW] } },
          select: { id: true, status: true },
        }),
    prisma.posBusinessSettings.findUnique({ where: { key: actor.companyId }, select: { vatMode: true, ...PAYMENT_METHODS_SELECT } }),
  ]);
  const settings = unwrap(taxRow) as ({ vatMode: string } & PaymentMethodSettings) | null;
  assertMethodsEnabled(settings, input.payments, !!options.forCardCharge);
  // A business that does not charge VAT sells every line at 0 % (IEPS stays as the product says).
  const chargesVat = settings?.vatMode !== POS_VAT_MODE.NONE;
  if (unwrap(openCharge)) {
    throw posRuleError("Esta venta tiene un cobro con tarjeta en la terminal. Espera su resultado o cancélalo antes de cobrar de otra forma.", "card_charge_open");
  }
  const card = unwrap(cardRow) as { id: string; isActive: boolean; rewardsAvailable: number; program: LoyaltyProgramRow | null } | null;
  const program = card?.isActive && card.program?.isActive ? card.program : null;
  const customer = unwrap(customerRow) as
    | { id: string; name: string; isActive: boolean; balanceCents: number; creditLimitCents: number }
    | null;
  if (customerId && (!customer || !customer.isActive)) {
    throw posRuleError("Ese cliente ya no está activo. Quítalo de la venta o elige otro.", "no_customer");
  }
  const variantById = new Map<string, any>((unwrap(variants) as any[]).map((v) => [v.id, v]));
  const stockByVariant = new Map<string, { id: string; quantityMilli: number; counted: boolean }>(
    (unwrap(stockRows) as any[]).map((s) => [s.variantId, { id: s.id, quantityMilli: s.quantityMilli, counted: !!s.countedAt }]),
  );

  const changedPrices = new Map<string, { variantId: string; priceCents: number; from: number; name: string }>();
  for (const line of input.lines) {
    const variant = variantById.get(line.variantId);
    if (!variant || line.unitPriceCents == null || line.unitPriceCents === variant.priceCents) continue;
    const name = variant.title ? `${variant.product?.name ?? ""} ${variant.title}` : variant.product?.name ?? "";
    changedPrices.set(variant.id, { variantId: variant.id, priceCents: variant.priceCents, from: line.unitPriceCents, name });
  }
  if (changedPrices.size) {
    const changed = [...changedPrices.values()];
    throw posRuleError(
      changed.length === 1
        ? `«${changed[0].name}» cambió de ${formatPosMoney(changed[0].from)} a ${formatPosMoney(changed[0].priceCents)}. Aún no se cobró: revisa el nuevo total.`
        : `Cambió el precio de ${changed.length} productos del carrito. Aún no se cobró: revisa el nuevo total.`,
      "price_changed",
      { prices: changed.map(({ variantId, priceCents }) => ({ variantId, priceCents })) },
    );
  }

  const saleId = randomUUID();
  let pricedLines = input.lines.map((line, index) => {
    const variant = variantById.get(line.variantId);
    if (!variant || !variant.isActive || !variant.product?.isActive) {
      throw posRuleError("Un producto del carrito ya no está a la venta. Quítalo y vuelve a cobrar.", "inactive");
    }
    const product = variant.product;
    if (product.type !== POS_PRODUCT_TYPE.BULK && line.quantityMilli % POS_QTY_SCALE !== 0) {
      throw posRuleError(`«${product.name}» se vende por pieza: usa cantidades enteras.`, "fraction");
    }
    const vatExempt = !!product.vatExempt;
    const vatBps = chargesVat && !vatExempt ? (product.taxBps ?? 0) : 0;
    const priced = priceLine({
      unitPriceCents: variant.priceCents,
      quantityMilli: line.quantityMilli,
      discountCents: line.discountCents ?? 0,
      vatBps,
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
      taxBps: vatBps,
      iepsBps: product.iepsBps ?? 0,
      vatExempt,
      discountCents: priced.discountCents,
      taxCents: priced.taxCents,
      iepsCents: priced.iepsCents,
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
  let totals = sumSale(pricedLines.map((l) => ({ grossCents: l.grossCents, discountCents: l.discountCents, lineTotalCents: l.lineTotalCents, taxCents: l.taxCents })));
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

  // Loyalty reward: on top of the cashier's discount, outside their cap.
  const redeem = !!input.redeemReward;
  if (redeem) {
    if (!customer) throw posRuleError("Elige al cliente para canjear su premio.", "reward_needs_customer");
    if (!program || !card) throw posRuleError("Este cliente no tiene tarjeta de lealtad activa.", "no_card");
    if (card.rewardsAvailable <= 0) throw posRuleError(`${customer.name} todavía no tiene premio para canjear.`, "no_reward");
    const extra = rewardDiscounts(
      pricedLines.map((l) => ({ variantId: l.variant, unitPriceCents: l.unitPriceCents, quantityMilli: l.quantityMilli, grossCents: l.grossCents, discountCents: l.discountCents })),
      program,
    );
    if (!Array.isArray(extra)) throw rewardError(extra.error, await rewardVariantName(prisma, program));
    pricedLines = pricedLines.map((l, i) => {
      if (!extra[i]) return l;
      const repriced = priceLine({
        unitPriceCents: l.unitPriceCents,
        quantityMilli: l.quantityMilli,
        discountCents: l.discountCents + extra[i],
        vatBps: l.taxBps,
        iepsBps: l.iepsBps,
      });
      return { ...l, discountCents: repriced.discountCents, taxCents: repriced.taxCents, iepsCents: repriced.iepsCents, lineTotalCents: repriced.lineTotalCents };
    });
    totals = sumSale(pricedLines.map((l) => ({ grossCents: l.grossCents, discountCents: l.discountCents, lineTotalCents: l.lineTotalCents, taxCents: l.taxCents })));
  }
  const stamp = !!program && !!card && totals.totalCents >= program.minPurchaseCents && totals.totalCents > 0;

  const settled = settlePayments(
    totals.totalCents,
    input.payments.map((p) => ({ method: p.method as PosPaymentMethod, amountCents: p.amountCents, reference: p.reference?.slice(0, 120) ?? null })) as PaymentInput[],
  );
  if ("error" in settled) throw posRuleError(settled.error, "payments");

  // Fiado: who may sell on credit, and the customer's limit.
  const creditCents = settled.payments
    .filter((p) => p.method === POS_PAYMENT_METHOD.CREDIT)
    .reduce((sum, p) => sum + p.amountCents, 0);
  let creditAuthorizedById: string | null = null;
  let allowOverLimit = false;
  if (creditCents > 0) {
    if (!customer) throw posRuleError("Elige al cliente para venderle fiado.", "credit_needs_customer");
    // Who let a cashier without `sale.credit` sell on credit is recorded in the movement.
    creditAuthorizedById = await authorizeAction(
      context,
      actor,
      POS_PERMISSION.SALE_CREDIT,
      input.supervisorPin,
      "Tu rol no puede vender fiado. Pide el PIN de un gerente.",
    );
    const available = customer.creditLimitCents - customer.balanceCents;
    if (creditCents > available) {
      creditAuthorizedById =
        (await authorizeAction(
          context,
          actor,
          POS_PERMISSION.CUSTOMERS_EDIT,
          input.supervisorPin,
          customer.creditLimitCents > 0
            ? `${customer.name} pasaría su límite de crédito (le quedan ${formatPosMoney(Math.max(0, available))}). Pide el PIN de un gerente.`
            : `${customer.name} no tiene crédito autorizado. Pide el PIN de un gerente.`,
        )) ?? creditAuthorizedById;
      allowOverLimit = true;
    }
  }

  const linesJson = pricedLines.map(({ grossCents: _g, sellWithoutStock: _s, ...rest }) => rest);
  const paysJson: PreparedPayment[] = settled.payments.map((p, i) => ({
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

  return {
    version: 1,
    companyId: actor.companyId,
    saleId,
    clientUuid: input.clientUuid,
    branchId,
    registerId: shift.registerId,
    shiftId: shift.id,
    who: { userId: actor.userId, staffId: actor.staffId, staffName: actor.staffName },
    totals: { subtotalCents: totals.subtotalCents, taxCents: totals.taxCents, discountCents: totals.discountCents, totalCents: totals.totalCents },
    changeCents: settled.changeCents,
    lines: linesJson,
    payments: paysJson,
    stock: stockJson,
    authorizedById,
    customerId: customer?.id ?? null,
    customerName: customer?.name ?? null,
    creditCents,
    allowOverLimit,
    accountMovementId: randomUUID(),
    creditAuthorizedById,
    cardId: card?.id ?? null,
    stampsRequired: program?.stampsRequired ?? 0,
    stamp,
    today: localToday(shift.branch?.timeZone || POS_DEFAULT_TIME_ZONE),
    redeem,
  };
}

/**
 * Saves a prepared sale (one statement) and returns its ticket. `force`: a card the terminal
 * already charged (see the statement's gate). Idempotent: the same sale saved twice returns the
 * first one.
 *
 * Queries: statement 1, ticket 1 (+ 1 when it was refused, to say why).
 */
export async function commitCheckout(
  context: KeystoneContext,
  prepared: PreparedCheckout,
  options: { force?: boolean } = {},
): Promise<PosTicket> {
  const prisma = posPrisma(context);
  const companyId = prepared.companyId;
  const saleId = prepared.saleId;
  const result = await prisma.$queryRawUnsafe(
    CHECKOUT_SQL,
    JSON.stringify(prepared.lines),
    JSON.stringify(prepared.payments),
    JSON.stringify(prepared.stock),
    prepared.branchId,
    companyId,
    saleId,
    prepared.clientUuid,
    prepared.totals.subtotalCents,
    prepared.totals.taxCents,
    prepared.totals.discountCents,
    prepared.totals.totalCents,
    prepared.changeCents,
    prepared.registerId,
    prepared.shiftId,
    prepared.who.staffId,
    prepared.authorizedById,
    prepared.customerId,
    prepared.creditCents,
    prepared.allowOverLimit,
    prepared.accountMovementId,
    prepared.creditAuthorizedById,
    prepared.cardId,
    prepared.stampsRequired,
    prepared.stamp,
    prepared.today,
    prepared.redeem,
    !!options.force,
  );
  if (result instanceof Error) {
    if (isUniqueViolation(result)) {
      // The same sale arrived twice at the same time: the other request saved it.
      const again = await loadTicket(prisma, companyId, { clientUuid: prepared.clientUuid });
      if (again) return again;
    }
    console.error("[posCheckout]", result);
    throw posRuleError("No pudimos guardar la venta. Intenta de nuevo; no se cobró dos veces.", "db");
  }
  const row = (result as any[])[0];
  if (!row) {
    const shiftNow = unwrap(
      await prisma.posShift.findFirst({ where: { id: prepared.shiftId, companyId }, select: { status: true } }),
    ) as { status: string } | null;
    if (shiftNow?.status !== POS_SHIFT_STATUS.OPEN && !options.force) {
      throw posRuleError("El turno se cerró mientras cobrabas. No se cobró; abre un turno nuevo para vender.", "shift_closed");
    }
    // The charge did not fit: another register used the customer's credit a moment ago.
    if (prepared.redeem) {
      throw posRuleError("Ese premio ya se canjeó en otra caja. Cobra sin el premio.", "reward_taken");
    }
    if (prepared.creditCents > 0) {
      throw posRuleError("El cliente ya no tiene crédito suficiente para esta venta. Pide el PIN de un gerente o cobra de otra forma.", "credit_limit");
    }
    throw posRuleError("La sucursal de este turno ya no existe.", "no_branch");
  }

  const who = { companyId, userId: prepared.who.userId, staffId: prepared.who.staffId, staffName: prepared.who.staffName };
  if (prepared.creditAuthorizedById) {
    void logActivity(context, {
      type: ACTIVITY_EVENT.POS_CREDIT_AUTHORIZED,
      summary: `Fiado sobre el límite autorizado en la venta ${row.folio}`,
      entityType: "PosSale",
      entityId: saleId,
      companyId,
      metadata: { creditCents: prepared.creditCents, customerId: prepared.customerId, staffId: prepared.who.staffId, authorizedById: prepared.creditAuthorizedById },
    });
    logPosActivity(context, who, {
      action: POS_ACTIVITY.CREDIT_AUTHORIZED,
      summary: `Fió ${mxn(prepared.creditCents)} a ${prepared.customerName ?? "un cliente"} sobre su límite (venta ${row.folio})`,
      branchId: prepared.branchId,
      registerId: prepared.registerId,
      entityType: "PosSale",
      entityId: saleId,
      amountCents: prepared.creditCents,
      authorizedById: prepared.creditAuthorizedById,
    });
  }

  if (prepared.authorizedById) {
    void logActivity(context, {
      type: ACTIVITY_EVENT.POS_DISCOUNT_AUTHORIZED,
      summary: `Descuento autorizado en la venta ${row.folio}`,
      entityType: "PosSale",
      entityId: saleId,
      companyId,
      metadata: { discountCents: prepared.totals.discountCents, staffId: prepared.who.staffId, authorizedById: prepared.authorizedById },
    });
    logPosActivity(context, who, {
      action: POS_ACTIVITY.DISCOUNT_AUTHORIZED,
      summary: `Dio un descuento de ${mxn(prepared.totals.discountCents)} sobre su tope (venta ${row.folio})`,
      branchId: prepared.branchId,
      registerId: prepared.registerId,
      entityType: "PosSale",
      entityId: saleId,
      amountCents: prepared.totals.discountCents,
      authorizedById: prepared.authorizedById,
    });
  }

  const ticket = await loadTicket(prisma, companyId, { id: saleId });
  if (!ticket) throw posRuleError("La venta se guardó pero no pudimos leerla. Búscala en Ventas.", "reload");
  return ticket;
}
