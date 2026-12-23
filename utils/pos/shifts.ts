import {
  POS_CARD_CHARGE_OPEN,
  POS_CASH_MOVEMENT_TYPE,
  POS_CUSTOMER_MOVEMENT_TYPE,
  POS_PAYMENT_METHOD,
  POS_RETURN_REFUND_METHOD,
  POS_RETURN_STATUS,
  POS_SALE_STATUS,
  POS_SERVICE_STATUS,
} from "../../models/Pos/constants";
import { POS_PERMISSION } from "../../models/Pos/permissions";
import type { PosActor } from "./actor";
import { posRuleError, unwrap } from "./errors";

/**
 * The numbers of a shift (X cut while open, Z cut when closing). Five grouped queries, however
 * many sales the shift has: payments by method (and card provider), cash movements by type, sales
 * by status, customer abonos by method, service payments by status, returns by refund method and
 * open card charges. Cash abonos and approved services (amount + fee, always cash) go into the
 * drawer, so they add to the expected cash; cash returns come out of it.
 */

export const POS_SHIFT_SUMMARY_TYPEDEFS = `
  type PosMethodTotal {
    method: String!
    "Card charged on a connected terminal (mercadopago); null for a card typed by hand or another method."
    provider: String
    "Received minus change."
    netCents: Int!
    count: Int!
  }

  type PosShiftServices {
    "Approved service payments and top-ups."
    count: Int!
    "Cash taken for them: amounts + fees. Null in a blind cut."
    cashCents: Int
    "Fees charged to customers."
    feesCents: Int!
    "Still waiting for the provider: the shift cannot close until they end."
    pendingCount: Int!
    "Without an answer from the company: the owner or a manager settles them. Not in the expected cash."
    reviewCount: Int!
    "Their amounts + fees: cash already in the drawer. Null in a blind cut."
    reviewCents: Int
  }

  type PosShiftReturns {
    count: Int!
    "Null in a blind cut."
    totalCents: Int
    "cash | card | other | credit. In a blind cut, without the cash line."
    byMethod: [PosMethodTotal!]!
    "Card refunds Mercado Pago has not confirmed yet."
    pendingCount: Int!
  }

  type PosShiftSummary {
    shiftId: ID!
    status: String!
    registerId: ID
    branchId: ID
    staffId: ID
    staffName: String
    openedAt: String
    closedAt: String
    openingCashCents: Int!
    salesCount: Int!
    "Null in a blind cut: with the card and transfer totals it gives away the cash."
    salesTotalCents: Int
    cancelledCount: Int!
    "Null in a blind cut."
    cashInCents: Int
    "Null in a blind cut."
    cashOutCents: Int
    "In a blind cut, without the cash line."
    byMethod: [PosMethodTotal!]!
    "Abonos of customers taken in this shift, by method. In a blind cut, without the cash line."
    customerPayments: [PosMethodTotal!]!
    "Services and top-ups, apart from the sales."
    services: PosShiftServices!
    "Returns (devoluciones) paid back in this shift, whatever shift the sale was in."
    returns: PosShiftReturns!
    "Card charges still at the terminal: the shift cannot close until they end."
    cardPendingCount: Int!
    "Null when the role does a blind cut (no cash.viewExpected)."
    expectedCashCents: Int
    countedCashCents: Int
    differenceCents: Int
  }
`;

export type ShiftNumbers = {
  salesCount: number;
  salesTotalCents: number;
  cancelledCount: number;
  cashInCents: number;
  cashOutCents: number;
  byMethod: Array<{ method: string; provider: string | null; netCents: number; count: number }>;
  customerPayments: Array<{ method: string; netCents: number; count: number }>;
  services: { count: number; cashCents: number; feesCents: number; pendingCount: number; reviewCount: number; reviewCents: number };
  returns: { count: number; totalCents: number; byMethod: Array<{ method: string; provider: string | null; netCents: number; count: number }>; pendingCount: number };
  cardPendingCount: number;
  expectedCashCents: number;
};

export async function computeShiftNumbers(prisma: any, shiftId: string, openingCashCents: number): Promise<ShiftNumbers> {
  const [payments, cashMoves, sales, abonos, servicesRows, returnRows, cardPending] = await Promise.all([
    prisma.posPayment.groupBy({
      by: ["method", "provider"],
      where: { shiftId, sale: { status: POS_SALE_STATUS.PAID } },
      _sum: { amountCents: true, changeCents: true },
      _count: { _all: true },
    }),
    prisma.posCashMovement.groupBy({
      by: ["type"],
      where: { shiftId },
      _sum: { amountCents: true },
    }),
    prisma.posSale.groupBy({
      by: ["status"],
      where: { shiftId },
      _sum: { totalCents: true },
      _count: { _all: true },
    }),
    prisma.posCustomerMovement.groupBy({
      by: ["method"],
      where: { shiftId, type: POS_CUSTOMER_MOVEMENT_TYPE.PAYMENT },
      _sum: { amountCents: true },
      _count: { _all: true },
    }),
    prisma.posServicePayment.groupBy({
      by: ["status", "needsManualReview", "resolvedAfterClose"],
      where: { shiftId },
      _sum: { amountCents: true, feeCents: true },
      _count: { _all: true },
    }),
    prisma.posSaleReturn.groupBy({
      by: ["refundMethod", "status"],
      where: { shiftId, status: { not: POS_RETURN_STATUS.FAILED } },
      _sum: { totalCents: true },
      _count: { _all: true },
    }),
    prisma.posCardCharge.count({ where: { shiftId, status: { in: [...POS_CARD_CHARGE_OPEN] } } }),
  ]);

  const byMethod = (unwrap(payments) as any[]).map((row) => ({
    method: row.method as string,
    provider: (row.provider as string | null) ?? null,
    netCents: (row._sum.amountCents ?? 0) - (row._sum.changeCents ?? 0),
    count: row._count._all as number,
  }));
  let cashInCents = 0;
  let cashOutCents = 0;
  for (const row of unwrap(cashMoves) as any[]) {
    if (row.type === POS_CASH_MOVEMENT_TYPE.IN) cashInCents = row._sum.amountCents ?? 0;
    if (row.type === POS_CASH_MOVEMENT_TYPE.OUT) cashOutCents = row._sum.amountCents ?? 0;
  }
  let salesCount = 0;
  let salesTotalCents = 0;
  let cancelledCount = 0;
  for (const row of unwrap(sales) as any[]) {
    if (row.status === POS_SALE_STATUS.PAID) {
      salesCount = row._count._all;
      salesTotalCents = row._sum.totalCents ?? 0;
    } else if (row.status === POS_SALE_STATUS.CANCELLED) {
      cancelledCount = row._count._all;
    }
  }
  // An abono lowers the balance, so its amount is negative in the account.
  const customerPayments = (unwrap(abonos) as any[])
    .filter((row) => row.method)
    .map((row) => ({
      method: row.method as string,
      provider: null,
      netCents: -(row._sum.amountCents ?? 0),
      count: row._count._all as number,
    }));
  const services = { count: 0, cashCents: 0, feesCents: 0, pendingCount: 0, reviewCount: 0, reviewCents: 0 };
  for (const row of unwrap(servicesRows) as any[]) {
    const n = row._count._all as number;
    if (row.needsManualReview || row.resolvedAfterClose) {
      // Settled after the close: the cut keeps saying what it said when it was counted.
      services.reviewCount += n;
      services.reviewCents += (row._sum.amountCents ?? 0) + (row._sum.feeCents ?? 0);
    } else if (row.status === POS_SERVICE_STATUS.APPROVED) {
      services.count += n;
      services.cashCents += (row._sum.amountCents ?? 0) + (row._sum.feeCents ?? 0);
      services.feesCents += row._sum.feeCents ?? 0;
    } else if (row.status === POS_SERVICE_STATUS.PENDING || row.status === POS_SERVICE_STATUS.UNCONFIRMED) {
      services.pendingCount += n;
    }
  }
  const returns = { count: 0, totalCents: 0, byMethod: [] as ShiftNumbers["returns"]["byMethod"], pendingCount: 0 };
  for (const row of unwrap(returnRows) as any[]) {
    const n = row._count._all as number;
    const cents = row._sum.totalCents ?? 0;
    returns.count += n;
    returns.totalCents += cents;
    if (row.status === POS_RETURN_STATUS.REFUND_PENDING) returns.pendingCount += n;
    const existing = returns.byMethod.find((m) => m.method === row.refundMethod);
    if (existing) {
      existing.netCents += cents;
      existing.count += n;
    } else {
      returns.byMethod.push({ method: row.refundMethod, provider: null, netCents: cents, count: n });
    }
  }
  const cashReturns = returns.byMethod.find((m) => m.method === POS_RETURN_REFUND_METHOD.CASH)?.netCents ?? 0;
  const cashNet = byMethod.filter((m) => m.method === POS_PAYMENT_METHOD.CASH).reduce((sum, m) => sum + m.netCents, 0);
  const cashAbonos = customerPayments.find((m) => m.method === POS_PAYMENT_METHOD.CASH)?.netCents ?? 0;
  return {
    salesCount,
    salesTotalCents,
    cancelledCount,
    cashInCents,
    cashOutCents,
    byMethod,
    customerPayments,
    services,
    returns,
    cardPendingCount: unwrap(cardPending) as number,
    expectedCashCents: openingCashCents + cashNet + cashAbonos + services.cashCents + cashInCents - cashOutCents - cashReturns,
  };
}

export type ShiftRow = {
  id: string;
  status: string;
  registerId: string | null;
  branchId: string | null;
  staffId: string | null;
  staffName: string | null;
  openedAt: Date | null;
  closedAt: Date | null;
  openingCashCents: number;
  expectedCashCents: number | null;
  countedCashCents: number | null;
  differenceCents: number | null;
};

export async function loadShift(prisma: any, companyId: string, shiftId: string): Promise<ShiftRow> {
  const row = unwrap(
    await prisma.posShift.findFirst({
      where: { id: shiftId, companyId },
      select: {
        id: true,
        status: true,
        registerId: true,
        branchId: true,
        staffId: true,
        openedAt: true,
        closedAt: true,
        openingCashCents: true,
        expectedCashCents: true,
        countedCashCents: true,
        differenceCents: true,
        staff: { select: { displayName: true } },
      },
    }),
  ) as any;
  if (!row) throw posRuleError("No encontramos ese turno.", "no_shift");
  return { ...row, staffName: row.staff?.displayName ?? null };
}

/**
 * The X/Z cut as the register shows it. Blind cut (no `cash.viewExpected`): nothing from which
 * the expected cash can be worked out by hand: no expected cash or difference, and neither the
 * cash collected, the cash in and out, nor the sales total (total minus card and transfer is the
 * cash). The sales count and the card and transfer totals stay, to check them against the terminal.
 */
export function buildShiftSummary(actor: PosActor, shift: ShiftRow, numbers: ShiftNumbers) {
  const canSee = actor.permissions.has(POS_PERMISSION.CASH_VIEW_EXPECTED);
  return {
    shiftId: shift.id,
    status: shift.status,
    registerId: shift.registerId,
    branchId: shift.branchId,
    staffId: shift.staffId,
    staffName: shift.staffName,
    openedAt: shift.openedAt ? new Date(shift.openedAt).toISOString() : null,
    closedAt: shift.closedAt ? new Date(shift.closedAt).toISOString() : null,
    openingCashCents: shift.openingCashCents,
    salesCount: numbers.salesCount,
    salesTotalCents: canSee ? numbers.salesTotalCents : null,
    cancelledCount: numbers.cancelledCount,
    cashInCents: canSee ? numbers.cashInCents : null,
    cashOutCents: canSee ? numbers.cashOutCents : null,
    byMethod: canSee ? numbers.byMethod : numbers.byMethod.filter((m) => m.method !== POS_PAYMENT_METHOD.CASH),
    customerPayments: canSee
      ? numbers.customerPayments
      : numbers.customerPayments.filter((m) => m.method !== POS_PAYMENT_METHOD.CASH),
    services: { ...numbers.services, cashCents: canSee ? numbers.services.cashCents : null, reviewCents: canSee ? numbers.services.reviewCents : null },
    returns: {
      count: numbers.returns.count,
      pendingCount: numbers.returns.pendingCount,
      totalCents: canSee ? numbers.returns.totalCents : null,
      byMethod: canSee ? numbers.returns.byMethod : numbers.returns.byMethod.filter((m) => m.method !== POS_RETURN_REFUND_METHOD.CASH),
    },
    cardPendingCount: numbers.cardPendingCount,
    expectedCashCents: canSee ? numbers.expectedCashCents : null,
    countedCashCents: shift.countedCashCents,
    differenceCents: canSee ? shift.differenceCents : null,
  };
}

/**
 * The expected cash of several shifts in one query, for screens that list them (posLiveMonitor).
 * Same sum as `computeShiftNumbers`: if a kind of cash is added there, add it here.
 */
export async function expectedCashByShift(prisma: any, shifts: Array<{ id: string; openingCashCents: number }>): Promise<Map<string, number>> {
  if (!shifts.length) return new Map();
  const rows = unwrap(
    await prisma.$queryRawUnsafe(
      `SELECT "shift", SUM("cents")::int AS "cents" FROM (
         SELECT p."shift", p."amountCents" - p."changeCents" AS "cents"
           FROM "PosPayment" p JOIN "PosSale" s ON s."id" = p."sale"
           WHERE p."shift" = ANY($1::text[]) AND p."method" = $2::text AND s."status" = $3::text
         UNION ALL
         SELECT "shift", CASE WHEN "type" = $4::text THEN "amountCents" ELSE -"amountCents" END
           FROM "PosCashMovement" WHERE "shift" = ANY($1::text[])
         UNION ALL
         SELECT "shift", -"amountCents"
           FROM "PosCustomerMovement" WHERE "shift" = ANY($1::text[]) AND "type" = $5::text AND "method" = $2::text
         UNION ALL
         SELECT "shift", "amountCents" + "feeCents"
           FROM "PosServicePayment" WHERE "shift" = ANY($1::text[]) AND "status" = $6::text
         UNION ALL
         SELECT "shift", -"totalCents"
           FROM "PosSaleReturn" WHERE "shift" = ANY($1::text[]) AND "refundMethod" = $7::text AND "status" <> $8::text
       ) cash GROUP BY "shift"`,
      shifts.map((s) => s.id),
      POS_PAYMENT_METHOD.CASH,
      POS_SALE_STATUS.PAID,
      POS_CASH_MOVEMENT_TYPE.IN,
      POS_CUSTOMER_MOVEMENT_TYPE.PAYMENT,
      POS_SERVICE_STATUS.APPROVED,
      POS_RETURN_REFUND_METHOD.CASH,
      POS_RETURN_STATUS.FAILED,
    ),
  ) as Array<{ shift: string; cents: number }>;
  const moved = new Map(rows.map((r) => [r.shift, r.cents]));
  return new Map(shifts.map((s) => [s.id, s.openingCashCents + (moved.get(s.id) ?? 0)]));
}
