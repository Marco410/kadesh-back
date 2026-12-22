import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_MAX_TAKE, POS_SALE_STATUS } from "../../../../models/Pos/constants";
import { POS_PERMISSION } from "../../../../models/Pos/permissions";
import { clampInt } from "../admin/shared";
import { canUseBranch, requirePosActor, requirePosPermission } from "../../../../utils/pos/actor";
import { assertPosReadable } from "../../../../utils/pos/app";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import { buildShiftSummary, computeShiftNumbers, loadShift } from "../../../../utils/pos/shifts";
import { reconcileOnRead } from "../../../../utils/pos/servicePayments";
import { reconcileCardChargesOnRead } from "../../../../utils/pos/cardPayments";
import { loadTicket } from "../../../../utils/pos/tickets";
import { daysBetween, isDayString, localDayRange, localToday } from "../../../../utils/pos/time";

/**
 * Read side of sales and shifts.
 *
 * - posShiftSummary: X cut of a shift (4 grouped queries). Blind cut without cash.viewExpected.
 * - posShiftSales: the sales of a shift, paged (1 query + the shift). Blind cut: no amounts.
 * - posTicket: a sale as a ticket, for reprinting.
 * - posSalesReport: the day (or a range up to 92 days) of a branch in the branch's time zone:
 *   totals, by cashier, by payment method, top 10 products. 5 grouped queries + 1 for names.
 * - posLowStock: variants at or below their minimum, paged (1 SQL query + 1 count).
 */

const typeDefs = `
  type PosReportStaffRow {
    staffId: ID
    staffName: String
    salesCount: Int!
    totalCents: Int!
  }

  type PosReportProductRow {
    variantId: ID
    name: String!
    quantityMilli: Int!
    totalCents: Int!
  }

  type PosSalesReport {
    branchId: ID!
    from: String!
    to: String!
    timeZone: String!
    salesCount: Int!
    totalCents: Int!
    taxCents: Int!
    discountCents: Int!
    cancelledCount: Int!
    "Paid sales where a loyalty card reward was redeemed."
    loyaltyRedeemedCount: Int!
    averageTicketCents: Int!
    byMethod: [PosMethodTotal!]!
    byStaff: [PosReportStaffRow!]!
    topProducts: [PosReportProductRow!]!
  }

  type PosLowStockRow {
    variantId: ID!
    name: String!
    sku: String
    unit: String!
    quantityMilli: Int!
    minMilli: Int!
  }

  type PosShiftSaleRow {
    id: ID!
    folio: String!
    status: String!
    "Null in a blind cut (no cash.viewExpected): added up by hand they give the cash."
    totalCents: Int
    createdAt: String!
  }

  type PosShiftSalesPage {
    items: [PosShiftSaleRow!]!
    amountsHidden: Boolean!
  }

  type PosLowStockPage {
    items: [PosLowStockRow!]!
    total: Int!
  }
`;

const definition = `
  "checkServices: asks the company now about every service payment of the shift still waiting for an answer («Revisar ahora»)."
  posShiftSummary(shiftId: ID!, checkServices: Boolean): PosShiftSummary!
  posShiftSales(shiftId: ID!, take: Int, skip: Int): PosShiftSalesPage!
  posTicket(saleId: ID!): PosTicket
  posSalesReport(branchId: ID!, from: String, to: String): PosSalesReport!
  posLowStock(branchId: ID!, take: Int, skip: Int): PosLowStockPage!
`;

const MAX_REPORT_DAYS = 92;

const resolver = {
  posShiftSummary: async (_root: unknown, { shiftId, checkServices }: { shiftId: string; checkServices?: boolean | null }, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    await assertPosReadable(context, actor.companyId);
    const prisma = posPrisma(context);
    const shift = await loadShift(prisma, actor.companyId, shiftId);
    const own = !!actor.staffId && shift.staffId === actor.staffId;
    if (!own && !actor.permissions.has(POS_PERMISSION.SHIFT_MANAGE_ANY) && !actor.permissions.has(POS_PERMISSION.REPORTS_VIEW)) {
      throw posRuleError("Solo puedes ver el corte de tu turno.", "forbidden");
    }
    if (shift.branchId && !canUseBranch(actor, shift.branchId)) throw posRuleError("No trabajas en esta sucursal.", "branch");
    // Service payments of this shift still waiting for an answer are asked about before counting.
    // «Revisar ahora» asks about every one of them without waiting for the schedule.
    await reconcileOnRead(context, actor.companyId, { shiftId: shift.id, force: !!checkServices });
    // Card charges at the terminal too: most reads find none and make no provider call.
    await reconcileCardChargesOnRead(context, actor.companyId, { shiftId: shift.id, force: !!checkServices, take: 5 });
    const numbers = await computeShiftNumbers(prisma, shift.id, shift.openingCashCents);
    return buildShiftSummary(actor, shift, numbers);
  },

  posShiftSales: async (
    _root: unknown,
    args: { shiftId: string; take?: number | null; skip?: number | null },
    context: KeystoneContext,
  ) => {
    const actor = await requirePosActor(context);
    await assertPosReadable(context, actor.companyId);
    const prisma = posPrisma(context);
    const shift = await loadShift(prisma, actor.companyId, args.shiftId);
    const own = !!actor.staffId && shift.staffId === actor.staffId;
    if (!own && !actor.permissions.has(POS_PERMISSION.SHIFT_MANAGE_ANY) && !actor.permissions.has(POS_PERMISSION.REPORTS_VIEW)) {
      throw posRuleError("Solo puedes ver las ventas de tu turno.", "forbidden");
    }
    if (shift.branchId && !canUseBranch(actor, shift.branchId)) throw posRuleError("No trabajas en esta sucursal.", "branch");
    const take = clampInt(args.take, 1, POS_MAX_TAKE, 20);
    const skip = clampInt(args.skip, 0, 1_000_000, 0);
    const rows = unwrap(
      await prisma.posSale.findMany({
        where: { shiftId: shift.id, companyId: actor.companyId },
        orderBy: { createdAt: "desc" },
        take,
        skip,
        select: { id: true, folio: true, status: true, totalCents: true, createdAt: true },
      }),
    ) as Array<{ id: string; folio: string; status: string; totalCents: number; createdAt: Date }>;
    const canSee = actor.permissions.has(POS_PERMISSION.CASH_VIEW_EXPECTED);
    return {
      amountsHidden: !canSee,
      items: rows.map((row) => ({
        id: row.id,
        folio: row.folio,
        status: row.status,
        totalCents: canSee ? row.totalCents : null,
        createdAt: new Date(row.createdAt).toISOString(),
      })),
    };
  },

  posTicket: async (_root: unknown, { saleId }: { saleId: string }, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    await assertPosReadable(context, actor.companyId);
    const ticket = await loadTicket(posPrisma(context), actor.companyId, { id: saleId });
    if (!ticket) return null;
    if (ticket.branchId && !canUseBranch(actor, ticket.branchId)) return null;
    return ticket;
  },

  posSalesReport: async (
    _root: unknown,
    args: { branchId: string; from?: string | null; to?: string | null },
    context: KeystoneContext,
  ) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.REPORTS_VIEW, "Tu rol no puede ver reportes.");
    await assertPosReadable(context, actor.companyId);
    if (!canUseBranch(actor, args.branchId)) throw posRuleError("No trabajas en esta sucursal.", "branch");
    const prisma = posPrisma(context);
    const branch = unwrap(
      await prisma.posBranch.findFirst({ where: { id: args.branchId, companyId: actor.companyId }, select: { id: true, timeZone: true } }),
    ) as { id: string; timeZone: string } | null;
    if (!branch) throw posRuleError("No encontramos esa sucursal.", "no_branch");

    const today = localToday(branch.timeZone);
    const from = isDayString(args.from) ? args.from : today;
    const to = isDayString(args.to) ? args.to : from;
    if (to < from) throw posRuleError("La fecha final va antes de la inicial.", "bad_range");
    if (daysBetween(from, to) > MAX_REPORT_DAYS) throw posRuleError(`El reporte cubre hasta ${MAX_REPORT_DAYS} días.`, "bad_range");
    const createdAt = localDayRange(from, to, branch.timeZone);
    const paid = { companyId: actor.companyId, branchId: branch.id, status: POS_SALE_STATUS.PAID, createdAt };

    const [totals, cancelled, redeemed, byMethod, byStaff, top] = await Promise.all([
      prisma.posSale.aggregate({ where: paid, _sum: { totalCents: true, taxCents: true, discountCents: true }, _count: { _all: true } }),
      prisma.posSale.count({ where: { ...paid, status: POS_SALE_STATUS.CANCELLED } }),
      prisma.posSale.count({ where: { ...paid, loyaltyRedeemed: true } }),
      prisma.posPayment.groupBy({
        by: ["method"],
        where: { companyId: actor.companyId, sale: paid },
        _sum: { amountCents: true, changeCents: true },
        _count: { _all: true },
      }),
      prisma.posSale.groupBy({ by: ["staffId"], where: paid, _sum: { totalCents: true }, _count: { _all: true } }),
      prisma.posSaleItem.groupBy({
        by: ["variantId", "name"],
        where: { companyId: actor.companyId, sale: paid },
        _sum: { quantityMilli: true, lineTotalCents: true },
        orderBy: { _sum: { lineTotalCents: "desc" } },
        take: 10,
      }),
    ]);
    const t = unwrap(totals) as any;
    const staffRows = unwrap(byStaff) as any[];
    const staffIds = staffRows.map((r) => r.staffId).filter(Boolean);
    const names = staffIds.length
      ? (unwrap(await prisma.posStaff.findMany({ where: { id: { in: staffIds } }, select: { id: true, displayName: true } })) as any[])
      : [];
    const nameById = new Map(names.map((n) => [n.id, n.displayName]));
    const salesCount = t._count._all ?? 0;
    const totalCents = t._sum.totalCents ?? 0;

    return {
      branchId: branch.id,
      from,
      to,
      timeZone: branch.timeZone,
      salesCount,
      totalCents,
      taxCents: t._sum.taxCents ?? 0,
      discountCents: t._sum.discountCents ?? 0,
      cancelledCount: Number(unwrap(cancelled)),
      loyaltyRedeemedCount: Number(unwrap(redeemed)),
      averageTicketCents: salesCount ? Math.round(totalCents / salesCount) : 0,
      byMethod: (unwrap(byMethod) as any[]).map((r) => ({
        method: r.method,
        netCents: (r._sum.amountCents ?? 0) - (r._sum.changeCents ?? 0),
        count: r._count._all,
      })),
      byStaff: staffRows
        .map((r) => ({ staffId: r.staffId, staffName: nameById.get(r.staffId) ?? null, salesCount: r._count._all, totalCents: r._sum.totalCents ?? 0 }))
        .sort((a, b) => b.totalCents - a.totalCents),
      topProducts: (unwrap(top) as any[]).map((r) => ({
        variantId: r.variantId,
        name: r.name,
        quantityMilli: r._sum.quantityMilli ?? 0,
        totalCents: r._sum.lineTotalCents ?? 0,
      })),
    };
  },

  posLowStock: async (
    _root: unknown,
    args: { branchId: string; take?: number | null; skip?: number | null },
    context: KeystoneContext,
  ) => {
    const actor = await requirePosActor(context);
    await assertPosReadable(context, actor.companyId);
    if (!canUseBranch(actor, args.branchId)) throw posRuleError("No trabajas en esta sucursal.", "branch");
    const take = clampInt(args.take, 1, POS_MAX_TAKE, 50);
    const skip = clampInt(args.skip, 0, 100_000, 0);
    const prisma = posPrisma(context);
    const [rows, count] = await Promise.all([
      prisma.$queryRawUnsafe(
        `SELECT v."id" AS "variantId",
           CASE WHEN v."title" = '' THEN p."name" ELSE p."name" || ' ' || v."title" END AS "name",
           v."sku", p."unit", s."quantityMilli", s."minMilli"
         FROM "PosStock" s
         JOIN "PosVariant" v ON v."id" = s."variant"
         JOIN "PosProduct" p ON p."id" = v."product"
         WHERE s."company" = $1::text AND s."branch" = $2::text AND s."minMilli" > 0 AND s."quantityMilli" <= s."minMilli"
           AND v."isActive" AND p."isActive"
         ORDER BY (s."quantityMilli"::float / NULLIF(s."minMilli", 0)) ASC, p."name" ASC
         LIMIT $3::int OFFSET $4::int`,
        actor.companyId,
        args.branchId,
        take,
        skip,
      ),
      prisma.$queryRawUnsafe(
        `SELECT count(*)::int AS "n" FROM "PosStock" s
         JOIN "PosVariant" v ON v."id" = s."variant"
         JOIN "PosProduct" p ON p."id" = v."product"
         WHERE s."company" = $1::text AND s."branch" = $2::text AND s."minMilli" > 0 AND s."quantityMilli" <= s."minMilli"
           AND v."isActive" AND p."isActive"`,
        actor.companyId,
        args.branchId,
      ),
    ]);
    return {
      items: (unwrap(rows) as any[]).map((r) => ({ ...r, sku: r.sku || null })),
      total: (unwrap(count) as any[])[0]?.n ?? 0,
    };
  },
};

export default { typeDefs, definition, resolver };
