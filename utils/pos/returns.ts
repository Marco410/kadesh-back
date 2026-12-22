import { randomUUID } from "crypto";
import type { KeystoneContext } from "@keystone-6/core/types";
import {
  POS_CARD_CHARGE_STATUS,
  POS_CARD_PROVIDER,
  POS_CARD_REFUND_MAX_DAYS,
  POS_PAYMENT_METHOD,
  POS_RETURN_REFUND_METHOD,
  POS_RETURN_STATUS,
  type PosReturnRefundMethod,
} from "../../models/Pos/constants";
import { getCardProvider } from "../cardPayments/provider";
import { getAccessToken } from "../cardPayments/tokens";
import { CardProviderError } from "../cardPayments/types";
import { tokenDeps } from "./cardPayments";
import { posPrisma, posRuleError, unwrap } from "./errors";

/**
 * Returns (devoluciones): some products of a paid sale come back. See PosSaleReturn for the model.
 *
 * One transaction, holding the sale row: the returned quantities go up only if they fit what was
 * sold (two returns at once cannot give back the same piece twice), the products put back on the
 * shelf return to stock with a `return` kárdex movement, the sale's returned total goes up, and a
 * credit refund lowers the customer's balance. A cash refund needs an open shift of the register
 * (it comes out of that drawer and that cut).
 *
 * A card refund goes to the provider after the transaction, with the return's id as idempotency
 * key. The provider confirms it in a moment (webhook or the next read): `refund_pending` → `done`.
 * If the provider refuses it, the return is undone and marked `failed`: quantities, stock, the
 * sale's total and nothing else go back, and the cashier is told to refund another way.
 */

type ChargeRef = { id: string; providerOrderId: string; providerPaymentId: string | null; amountCents: number };

export { returnAmounts, type ReturnLineInput, type SaleItemRow } from "./returnAmounts";
import { returnAmounts, type ReturnLineInput, type SaleItemRow } from "./returnAmounts";

export type ReturnInput = {
  saleId: string;
  lines: ReturnLineInput[];
  refundMethod: PosReturnRefundMethod;
  reason: string;
  /** The open shift the cash comes out of (cash refunds), or where the return is recorded. */
  shiftId: string | null;
  staffId: string;
  authorizedById: string | null;
  companyId: string;
};

export type ReturnResult = { id: string; status: string; totalCents: number; message: string | null };

class ReturnRefused extends Error {
  constructor(readonly userMessage: string, readonly reason: string) {
    super(userMessage);
  }
}

/** Validates, writes the return and, for a card, sends the refund. */
export async function createReturn(context: KeystoneContext, input: ReturnInput): Promise<ReturnResult> {
  const prisma = posPrisma(context);
  const sale = unwrap(
    await prisma.posSale.findFirst({
      where: { id: input.saleId, companyId: input.companyId },
      select: {
        id: true,
        folio: true,
        status: true,
        branchId: true,
        registerId: true,
        customerId: true,
        totalCents: true,
        returnedCents: true,
        createdAt: true,
        items: { select: { id: true, name: true, variantId: true, quantityMilli: true, returnedMilli: true, lineTotalCents: true, unitCostCents: true } },
        payments: { select: { method: true, amountCents: true, changeCents: true, provider: true, providerOrderId: true, providerPaymentId: true } },
      },
    }),
  ) as any;
  if (!sale) throw posRuleError("No encontramos esa venta.", "no_sale");
  if (sale.status !== "paid") throw posRuleError("Esta venta está cancelada: no admite devoluciones.", "cancelled");
  if (!input.lines.length) throw posRuleError("Elige al menos un producto a devolver.", "empty");

  const priced = returnAmounts(sale.items as SaleItemRow[], input.lines);
  const totalCents = priced.reduce((sum, p) => sum + p.amountCents, 0);
  if (totalCents <= 0 && input.refundMethod !== POS_RETURN_REFUND_METHOD.OTHER) {
    throw posRuleError("Esos productos no se cobraron: no hay dinero que devolver. Elige «Otra forma» para registrar solo la devolución.", "zero");
  }
  if (sale.returnedCents + totalCents > sale.totalCents) throw posRuleError("La devolución pasa del total de la venta.", "over_total");

  // Where the money goes.
  let cardCharge = null as ChargeRef | null;
  if (input.refundMethod === POS_RETURN_REFUND_METHOD.CASH) {
    if (!input.shiftId) throw posRuleError("Abre un turno en esta caja para devolver en efectivo.", "no_shift");
  } else if (input.refundMethod === POS_RETURN_REFUND_METHOD.CARD) {
    const pay = (sale.payments as any[]).find((p) => p.provider === POS_CARD_PROVIDER.MERCADOPAGO && p.providerOrderId);
    if (!pay) throw posRuleError("Esta venta no se cobró con la terminal conectada: devuelve en efectivo o con «Otra forma».", "no_card_payment");
    if (Date.now() - new Date(sale.createdAt).getTime() > POS_CARD_REFUND_MAX_DAYS * 24 * 3600_000) {
      throw posRuleError(`Mercado Pago reembolsa hasta ${POS_CARD_REFUND_MAX_DAYS} días después del cobro. Devuelve en efectivo.`, "refund_period");
    }
    const charge = unwrap(
      await prisma.posCardCharge.findFirst({
        where: { companyId: input.companyId, providerOrderId: pay.providerOrderId, status: POS_CARD_CHARGE_STATUS.PAID },
        select: { id: true, providerOrderId: true, providerPaymentId: true, amountCents: true },
      }),
    ) as ChargeRef | null;
    if (!charge) throw posRuleError("No encontramos el cobro con tarjeta de esta venta.", "no_charge");
    const already = unwrap(
      await prisma.posSaleReturn.aggregate({
        where: { cardChargeId: charge.id, status: { not: POS_RETURN_STATUS.FAILED } },
        _sum: { totalCents: true },
      }),
    ) as any;
    const left = charge.amountCents - (already?._sum?.totalCents ?? 0);
    if (totalCents > left) {
      throw posRuleError(`A la tarjeta se le pueden devolver hasta $${(left / 100).toFixed(2)}. Devuelve el resto en efectivo.`, "over_card");
    }
    if (!getCardProvider()) throw posRuleError("El reembolso a tarjeta no está disponible ahora. Devuelve en efectivo.", "card_unavailable");
    cardCharge = charge;
  } else if (input.refundMethod === POS_RETURN_REFUND_METHOD.CREDIT) {
    if (!sale.customerId) throw posRuleError("La venta no tiene cliente: no hay saldo que bajar.", "no_customer");
    const credit = (sale.payments as any[]).filter((p) => p.method === POS_PAYMENT_METHOD.CREDIT).reduce((s, p) => s + p.amountCents, 0);
    const already = unwrap(
      await prisma.posSaleReturn.aggregate({
        where: { saleId: sale.id, refundMethod: POS_RETURN_REFUND_METHOD.CREDIT, status: { not: POS_RETURN_STATUS.FAILED } },
        _sum: { totalCents: true },
      }),
    ) as any;
    if (totalCents > credit - (already?._sum?.totalCents ?? 0)) {
      throw posRuleError("La devolución a saldo pasa de lo que se vendió fiado. Devuelve el resto en efectivo.", "over_credit");
    }
  }

  const returnId = randomUUID();
  const items = priced.map((p) => ({ saleItemId: p.item.id, name: p.item.name, quantityMilli: p.line.quantityMilli, amountCents: p.amountCents, restock: !!p.line.restock }));

  try {
    await prisma.$transaction(async (tx: any) => {
      const locked = unwrap(
        await tx.$queryRawUnsafe(`SELECT "id" FROM "PosSale" WHERE "id" = $1 AND "company" = $2 AND "status" = 'paid' FOR UPDATE`, sale.id, input.companyId),
      ) as any[];
      if (!locked.length) throw new ReturnRefused("Esta venta se canceló mientras devolvías.", "cancelled");
      if (input.shiftId) {
        const open = unwrap(
          await tx.$queryRawUnsafe(`SELECT "id" FROM "PosShift" WHERE "id" = $1 AND "company" = $2 AND "status" = 'open' FOR SHARE`, input.shiftId, input.companyId),
        ) as any[];
        if (!open.length) throw new ReturnRefused("El turno ya se cerró. Abre uno nuevo para devolver.", "shift_closed");
      }
      for (const p of priced) {
        const n = unwrap(
          await tx.$executeRawUnsafe(
            `UPDATE "PosSaleItem" SET "returnedMilli" = "returnedMilli" + $1 WHERE "id" = $2 AND "sale" = $3 AND "returnedMilli" + $1 <= "quantityMilli"`,
            p.line.quantityMilli,
            p.item.id,
            sale.id,
          ),
        ) as number;
        if (n !== 1) throw new ReturnRefused(`Otra devolución de «${p.item.name}» se registró hace un momento. Revisa las cantidades.`, "over_return");
      }
      unwrap(await tx.$executeRawUnsafe(`UPDATE "PosSale" SET "returnedCents" = "returnedCents" + $1 WHERE "id" = $2`, totalCents, sale.id));
      await restock(tx, input.companyId, sale, priced.filter((p) => p.line.restock).map((p) => ({ variantId: p.item.variantId, q: p.line.quantityMilli, cost: p.item.unitCostCents })), input.staffId, input.authorizedById, 1, "Devolución");
      if (input.refundMethod === POS_RETURN_REFUND_METHOD.CREDIT) {
        const rows = unwrap(
          await tx.$queryRawUnsafe(
            `UPDATE "PosCustomer" SET "balanceCents" = "balanceCents" - $1, "updatedAt" = now() WHERE "id" = $2 AND "company" = $3 RETURNING "balanceCents"`,
            totalCents,
            sale.customerId,
            input.companyId,
          ),
        ) as Array<{ balanceCents: number }>;
        unwrap(
          await tx.posCustomerMovement.create({
            data: {
              companyId: input.companyId,
              customerId: sale.customerId,
              type: "return",
              amountCents: -totalCents,
              resultingBalanceCents: rows[0]?.balanceCents ?? 0,
              saleId: sale.id,
              shiftId: input.shiftId,
              branchId: sale.branchId,
              staffId: input.staffId,
              authorizedById: input.authorizedById,
              note: "Devolución",
            },
          }),
        );
      }
      unwrap(
        await tx.posSaleReturn.create({
          data: {
            id: returnId,
            companyId: input.companyId,
            saleId: sale.id,
            shiftId: input.shiftId,
            branchId: sale.branchId,
            registerId: sale.registerId,
            staffId: input.staffId,
            authorizedById: input.authorizedById,
            cardChargeId: cardCharge?.id ?? null,
            reason: input.reason,
            totalCents,
            refundMethod: input.refundMethod,
            status: cardCharge ? POS_RETURN_STATUS.REFUND_PENDING : POS_RETURN_STATUS.DONE,
            items,
          },
        }),
      );
    });
  } catch (error) {
    if (error instanceof ReturnRefused) throw posRuleError(error.userMessage, error.reason);
    throw error;
  }

  if (!cardCharge) return { id: returnId, status: POS_RETURN_STATUS.DONE, totalCents, message: null };
  return sendCardRefund(context, input.companyId, returnId, cardCharge, totalCents);
}

/** Stock back (sign 1) or out again (sign -1) for the restocked lines whose sale moved stock. */
async function restock(
  tx: any,
  companyId: string,
  sale: { id: string; branchId: string | null },
  lines: Array<{ variantId: string | null; q: number; cost: number }>,
  staffId: string | null,
  authorizedById: string | null,
  sign: 1 | -1,
  reason: string,
): Promise<void> {
  if (!lines.length || !sale.branchId) return;
  // Only variants this sale took out of stock (a service or an uncounted line did not).
  const moved = unwrap(
    await tx.posStockMovement.findMany({ where: { saleId: sale.id, type: "sale" }, select: { variantId: true } }),
  ) as Array<{ variantId: string }>;
  const tracked = new Set(moved.map((m) => m.variantId));
  for (const line of lines) {
    if (!line.variantId || !tracked.has(line.variantId)) continue;
    const q = sign * line.q;
    const rows = unwrap(
      await tx.$queryRawUnsafe(
        `UPDATE "PosStock" SET "quantityMilli" = "quantityMilli" + $1, "updatedAt" = now()
         WHERE "variant" = $2 AND "branch" = $3 AND "company" = $4 RETURNING "quantityMilli"`,
        q,
        line.variantId,
        sale.branchId,
        companyId,
      ),
    ) as Array<{ quantityMilli: number }>;
    if (!rows.length) continue;
    unwrap(
      await tx.posStockMovement.create({
        data: {
          companyId,
          type: "return",
          quantityMilli: q,
          resultingMilli: rows[0].quantityMilli,
          unitCostCents: line.cost,
          variantId: line.variantId,
          branchId: sale.branchId,
          staffId,
          authorizedById,
          saleId: sale.id,
          reason,
        },
      }),
    );
  }
}

async function sendCardRefund(
  context: KeystoneContext,
  companyId: string,
  returnId: string,
  charge: { id: string; providerOrderId: string; providerPaymentId: string | null; amountCents: number },
  totalCents: number,
): Promise<ReturnResult> {
  const prisma = posPrisma(context);
  const provider = getCardProvider()!;
  // Whole order back in one go: a total refund (Mercado Pago refuses a partial one for the full amount in some cases).
  const already = unwrap(
    await prisma.posSaleReturn.aggregate({ where: { cardChargeId: charge.id, status: { not: POS_RETURN_STATUS.FAILED }, id: { not: returnId } }, _sum: { totalCents: true } }),
  ) as any;
  const whole = (already?._sum?.totalCents ?? 0) === 0 && totalCents === charge.amountCents;
  try {
    const token = await getAccessToken(tokenDeps(context, provider), companyId);
    const result = await provider.refundOrder(token, {
      idempotencyKey: returnId,
      orderId: charge.providerOrderId,
      partial: whole ? null : { paymentId: charge.providerPaymentId ?? "", amountCents: totalCents },
    });
    unwrap(
      await prisma.posSaleReturn.update({
        where: { id: returnId },
        data: { providerRefundId: result.refundId, providerStatus: result.status, providerResponse: (result.raw ?? null) as any },
      }),
    );
  } catch (error) {
    if (error instanceof CardProviderError && error.definitive) {
      const message =
        error.code === "refund_period_exceeded"
          ? "Mercado Pago ya no permite reembolsar este cobro."
          : error.code === "order_already_refunded"
            ? "Ese cobro ya estaba reembolsado en Mercado Pago."
            : `Mercado Pago rechazó el reembolso${error.message ? `: ${error.message}` : "."}`;
      await undoReturn(context, companyId, returnId, message, error.raw);
      return { id: returnId, status: POS_RETURN_STATUS.FAILED, totalCents, message: `${message} No se registró la devolución: devuelve en efectivo.` };
    }
    // Unknown: the refund may have gone through. It stays pending; the webhook or the next read says.
    unwrap(await prisma.posSaleReturn.update({ where: { id: returnId }, data: { message: "Confirmando el reembolso con Mercado Pago…" } }));
  }
  await syncReturnRefunds(context, companyId, charge.providerOrderId);
  const row = unwrap(await prisma.posSaleReturn.findFirst({ where: { id: returnId }, select: { status: true, message: true } })) as { status: string; message: string | null };
  return { id: returnId, status: row.status, totalCents, message: row.message };
}

/** A refused card refund: the return is taken back, as if it never happened. */
async function undoReturn(context: KeystoneContext, companyId: string, returnId: string, message: string, raw: unknown): Promise<void> {
  const prisma = posPrisma(context);
  await prisma.$transaction(async (tx: any) => {
    const ret = unwrap(
      await tx.posSaleReturn.updateMany({
        where: { id: returnId, companyId, status: POS_RETURN_STATUS.REFUND_PENDING },
        data: { status: POS_RETURN_STATUS.FAILED, message, providerResponse: (raw ?? null) as any },
      }),
    ) as { count: number };
    if (!ret.count) return;
    const row = unwrap(
      await tx.posSaleReturn.findFirst({
        where: { id: returnId },
        select: { saleId: true, totalCents: true, items: true, staffId: true, authorizedById: true, sale: { select: { id: true, branchId: true, items: { select: { id: true, variantId: true, unitCostCents: true } } } } },
      }),
    ) as any;
    const items = (row.items ?? []) as Array<{ saleItemId: string; quantityMilli: number; restock: boolean }>;
    for (const it of items) {
      unwrap(await tx.$executeRawUnsafe(`UPDATE "PosSaleItem" SET "returnedMilli" = GREATEST(0, "returnedMilli" - $1) WHERE "id" = $2`, it.quantityMilli, it.saleItemId));
    }
    unwrap(await tx.$executeRawUnsafe(`UPDATE "PosSale" SET "returnedCents" = GREATEST(0, "returnedCents" - $1) WHERE "id" = $2`, row.totalCents, row.saleId));
    const byItem = new Map<string, any>((row.sale?.items ?? []).map((i: any) => [i.id, i]));
    await restock(
      tx,
      companyId,
      { id: row.saleId, branchId: row.sale?.branchId ?? null },
      items.filter((i) => i.restock).map((i) => ({ variantId: byItem.get(i.saleItemId)?.variantId ?? null, q: i.quantityMilli, cost: byItem.get(i.saleItemId)?.unitCostCents ?? 0 })),
      row.staffId,
      row.authorizedById,
      -1,
      "Reembolso rechazado: devolución deshecha",
    );
  });
}

/**
 * Card refunds of an order still waiting for confirmation are settled from the order as Mercado
 * Pago has it now. Called by the webhook and after sending a refund. Makes no provider call when
 * the order has no pending refund.
 */
export async function syncReturnRefunds(context: KeystoneContext, companyId: string, orderId: string): Promise<void> {
  const prisma = posPrisma(context);
  const charge = unwrap(
    await prisma.posCardCharge.findFirst({ where: { companyId, providerOrderId: orderId }, select: { id: true } }),
  ) as { id: string } | null;
  if (!charge) return;
  const pending = unwrap(
    await prisma.posSaleReturn.findMany({
      where: { companyId, cardChargeId: charge.id, status: POS_RETURN_STATUS.REFUND_PENDING },
      select: { id: true, providerRefundId: true },
      take: 20,
    }),
  ) as Array<{ id: string; providerRefundId: string | null }>;
  if (!pending.length) return;
  const provider = getCardProvider();
  if (!provider) return;
  let snapshot;
  try {
    snapshot = await provider.getOrder(await getAccessToken(tokenDeps(context, provider), companyId), orderId);
  } catch {
    return;
  }
  const kept = unwrap(
    await prisma.posSaleReturn.aggregate({ where: { cardChargeId: charge.id, status: { not: POS_RETURN_STATUS.FAILED } }, _sum: { totalCents: true } }),
  ) as any;
  const everyRefunded = snapshot.refundedCents >= (kept?._sum?.totalCents ?? 0);
  for (const ret of pending) {
    const refund = ret.providerRefundId ? snapshot.refunds.find((r) => r.id === ret.providerRefundId) : null;
    if ((refund && ["processed", "approved"].includes(refund.status ?? "")) || everyRefunded) {
      unwrap(await prisma.posSaleReturn.update({ where: { id: ret.id }, data: { status: POS_RETURN_STATUS.DONE, providerStatus: refund?.status ?? "processed", message: null } }));
    } else if (refund && ["failed", "rejected", "canceled"].includes(refund.status ?? "")) {
      await undoReturn(context, companyId, ret.id, "Mercado Pago rechazó el reembolso. Devuelve en efectivo.", snapshot.raw);
    }
  }
  unwrap(await prisma.posCardCharge.updateMany({ where: { id: charge.id }, data: { refundedCents: snapshot.refundedCents } }));
}
