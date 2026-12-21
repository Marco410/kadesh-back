import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_SALE_STATUS, POS_SERVICE_STATUS } from "../../../../models/Pos/constants";
import { POS_PERMISSION } from "../../../../models/Pos/permissions";
import { canUseBranch, requirePosActor, requirePosPermission } from "../../../../utils/pos/actor";
import { assertPosReadable } from "../../../../utils/pos/app";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import { localDayStart, localToday, shiftDayString } from "../../../../utils/pos/time";

/**
 * posDashboard: what the panel's home shows that posSalesReport does not, for one branch.
 *
 * - Daily totals for the last `days` days (7 or 30) and the period before them (1 grouped query).
 * - Today and the same weekday a week ago, by hour, plus last week's total up to this time of day
 *   (1 grouped query): "how is today going" compared fairly, not against a finished day.
 * - Open shifts of the branch (1 query, at most one per register) and the low-stock count (1 query).
 *
 * Days and hours are the branch's, not the server's. Uses the (branch, createdAt) index on PosSale.
 * The front sends it in the same document as posSalesReport (today) and posLowStock (top 5): one
 * request per visit or branch change, no polling.
 */

const typeDefs = `
  type PosDashboardDay {
    day: String!
    totalCents: Int!
    salesCount: Int!
  }

  type PosDashboardHour {
    hour: Int!
    todayCents: Int!
    lastWeekCents: Int!
  }

  type PosDashboardShift {
    shiftId: ID!
    registerName: String
    staffName: String
    openedAt: String
  }

  type PosDashboard {
    branchId: ID!
    timeZone: String!
    today: String!
    days: [PosDashboardDay!]!
    periodTotalCents: Int!
    previousPeriodTotalCents: Int!
    hours: [PosDashboardHour!]!
    lastWeekDay: String!
    lastWeekSoFarCents: Int!
    lastWeekSoFarCount: Int!
    openShifts: [PosDashboardShift!]!
    lowStockCount: Int!
  }

  type PosInsightHeatCell {
    "1 = lunes … 7 = domingo"
    weekday: Int!
    hour: Int!
    totalCents: Int!
    salesCount: Int!
  }

  type PosInsightCategory {
    name: String!
    totalCents: Int!
  }

  type PosInsightDay {
    day: String!
    totalCents: Int!
    salesCount: Int!
    withCustomerCount: Int!
    "Only with cost.view: sales of lines that have a cost, VAT included (to tell how much of the sales is covered)."
    costedSalesCents: Int
    "Only with cost.view: those same sales without VAT."
    costedNetSalesCents: Int
    "Only with cost.view: costedNetSalesCents minus their cost, also without VAT."
    profitCents: Int
  }

  "Approved services and top-ups of the period. They are not sales: the bill or top-up amount is not income."
  type PosInsightServices {
    count: Int!
    "What customers paid for them: amounts + fees."
    collectedCents: Int!
    feesCents: Int!
    "Only with cost.view: fees + commissions − what the provider charges ($7 per bill)."
    profitCents: Int
  }

  "This period against the one before (same length): sales, distinct customers, units sold."
  type PosInsightSummary {
    salesCount: Int!
    previousSalesCount: Int!
    customers: Int!
    previousCustomers: Int!
    "Pieces sold, in thousandths; a line sold by weight or length counts as one."
    unitsMilli: Int!
    previousUnitsMilli: Int!
  }

  type PosInsightProduct {
    variantId: ID
    name: String!
    unit: String!
    quantityMilli: Int!
    totalCents: Int!
  }

  type PosInsightSale {
    id: ID!
    folio: String!
    status: String!
    totalCents: Int!
    customerName: String
    createdAt: String!
  }

  type PosDashboardInsights {
    summary: PosInsightSummary!
    "Top 5 of the period by amount."
    topProducts: [PosInsightProduct!]!
    "The branch's latest 5 sales, cancelled ones included."
    recentSales: [PosInsightSale!]!
    days: [PosInsightDay!]!
    heat: [PosInsightHeatCell!]!
    categories: [PosInsightCategory!]!
    canSeeCost: Boolean!
    "Whole business, not only this branch."
    receivableCents: Int!
    customersOwing: Int!
    services: PosInsightServices!
  }
`;

const definition = `
  posDashboard(branchId: ID!, days: Int): PosDashboard!
  posDashboardInsights(branchId: ID!, days: Int): PosDashboardInsights!
`;

const ALLOWED_DAYS = new Set([7, 30]);

// "createdAt" is stored as UTC without a zone: read it as UTC, then move it to the branch's zone.
const LOCAL = `(s."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE $3::text)`;

const resolver: Record<string, unknown> = {
  posDashboard: async (_root: unknown, args: { branchId: string; days?: number | null }, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.REPORTS_VIEW, "Tu rol no puede ver reportes.");
    await assertPosReadable(context, actor.companyId);
    if (!canUseBranch(actor, args.branchId)) throw posRuleError("No trabajas en esta sucursal.", "branch");
    const prisma = posPrisma(context);
    const branch = unwrap(
      await prisma.posBranch.findFirst({ where: { id: args.branchId, companyId: actor.companyId }, select: { id: true, timeZone: true } }),
    ) as { id: string; timeZone: string } | null;
    if (!branch) throw posRuleError("No encontramos esa sucursal.", "no_branch");

    const days = ALLOWED_DAYS.has(args.days ?? 0) ? (args.days as number) : 7;
    const tz = branch.timeZone;
    const now = new Date();
    const today = localToday(tz, now);
    const periodStart = shiftDayString(today, -(days - 1));
    const previousStart = shiftDayString(periodStart, -days);
    const lastWeekDay = shiftDayString(today, -7);
    const rangeStart = localDayStart(previousStart, tz);
    const rangeEnd = localDayStart(shiftDayString(today, 1), tz);
    const lastWeekStart = localDayStart(lastWeekDay, tz);
    const todayStart = localDayStart(today, tz);
    // The same moment of the day, one week ago.
    const lastWeekNow = new Date(now.getTime() - 7 * 86_400_000);

    const [dailyRows, hourRows, shifts, lowStock] = await Promise.all([
      prisma.$queryRawUnsafe(
        `SELECT to_char(${LOCAL}, 'YYYY-MM-DD') AS "day",
           COALESCE(SUM(s."totalCents"), 0)::int AS "totalCents", COUNT(*)::int AS "salesCount"
         FROM "PosSale" s
         WHERE s."company" = $1::text AND s."branch" = $2::text AND s."status" = $4::text
           AND s."createdAt" >= $5 AND s."createdAt" < $6
         GROUP BY 1`,
        actor.companyId,
        branch.id,
        tz,
        POS_SALE_STATUS.PAID,
        rangeStart,
        rangeEnd,
      ),
      prisma.$queryRawUnsafe(
        `SELECT (s."createdAt" >= $7) AS "isToday", EXTRACT(HOUR FROM ${LOCAL})::int AS "hour",
           COALESCE(SUM(s."totalCents"), 0)::int AS "totalCents",
           COALESCE(SUM(s."totalCents") FILTER (WHERE s."createdAt" < $8), 0)::int AS "soFarCents",
           (COUNT(*) FILTER (WHERE s."createdAt" < $8))::int AS "soFarCount"
         FROM "PosSale" s
         WHERE s."company" = $1::text AND s."branch" = $2::text AND s."status" = $4::text
           AND ((s."createdAt" >= $5 AND s."createdAt" < $6) OR s."createdAt" >= $7)
         GROUP BY 1, 2`,
        actor.companyId,
        branch.id,
        tz,
        POS_SALE_STATUS.PAID,
        lastWeekStart,
        localDayStart(shiftDayString(lastWeekDay, 1), tz),
        todayStart,
        lastWeekNow,
      ),
      prisma.posShift.findMany({
        where: { companyId: actor.companyId, branchId: branch.id, status: "open" },
        select: { id: true, openedAt: true, register: { select: { name: true } }, staff: { select: { displayName: true } } },
        orderBy: { openedAt: "asc" },
        take: 50,
      }),
      prisma.$queryRawUnsafe(
        `SELECT count(*)::int AS "n" FROM "PosStock" s
         JOIN "PosVariant" v ON v."id" = s."variant"
         JOIN "PosProduct" p ON p."id" = v."product"
         WHERE s."company" = $1::text AND s."branch" = $2::text AND s."minMilli" > 0 AND s."quantityMilli" <= s."minMilli"
           AND v."isActive" AND p."isActive"`,
        actor.companyId,
        branch.id,
      ),
    ]);

    const byDay = new Map((unwrap(dailyRows) as Array<{ day: string; totalCents: number; salesCount: number }>).map((r) => [r.day, r]));
    const series = Array.from({ length: days }, (_, i) => {
      const day = shiftDayString(periodStart, i);
      const row = byDay.get(day);
      return { day, totalCents: row?.totalCents ?? 0, salesCount: row?.salesCount ?? 0 };
    });
    let previousPeriodTotalCents = 0;
    for (const [day, row] of byDay) if (day < periodStart) previousPeriodTotalCents += row.totalCents;

    const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, todayCents: 0, lastWeekCents: 0 }));
    let lastWeekSoFarCents = 0;
    let lastWeekSoFarCount = 0;
    for (const r of unwrap(hourRows) as Array<{ isToday: boolean; hour: number; totalCents: number; soFarCents: number; soFarCount: number }>) {
      const slot = hours[r.hour];
      if (!slot) continue;
      if (r.isToday) slot.todayCents += r.totalCents;
      else {
        slot.lastWeekCents += r.totalCents;
        lastWeekSoFarCents += r.soFarCents;
        lastWeekSoFarCount += r.soFarCount;
      }
    }

    return {
      branchId: branch.id,
      timeZone: tz,
      today,
      days: series,
      periodTotalCents: series.reduce((sum, d) => sum + d.totalCents, 0),
      previousPeriodTotalCents,
      hours,
      lastWeekDay,
      lastWeekSoFarCents,
      lastWeekSoFarCount,
      openShifts: (unwrap(shifts) as any[]).map((s) => ({
        shiftId: s.id,
        registerName: s.register?.name ?? null,
        staffName: s.staff?.displayName ?? null,
        openedAt: s.openedAt ? new Date(s.openedAt).toISOString() : null,
      })),
      lowStockCount: (unwrap(lowStock) as any[])[0]?.n ?? 0,
    };
  },
};

/**
 * posDashboardInsights: the panel's deeper charts for the same period (7 or 30 days), sent in the
 * same document as posDashboard. 8 queries in parallel, all on the (branch, createdAt) index:
 * - per day: sales, how many had a customer, and (cost.view only) sales and cost of costed lines;
 * - weekday × hour: when the shop sells (at most 7 × 24 rows);
 * - by category (rows = categories of the business; the front keeps the top ones);
 * - receivables of the whole business (one aggregate over its customers);
 * - this period against the previous one: sales and distinct customers (1 grouped query, 2 rows),
 *   units sold (1 grouped query over the lines, 2 rows);
 * - top 5 products of the period (grouped by variant, LIMIT 5) and the latest 5 sales (take 5).
 */
async function insights(_root: unknown, args: { branchId: string; days?: number | null }, context: KeystoneContext) {
  const actor = await requirePosActor(context);
  requirePosPermission(actor, POS_PERMISSION.REPORTS_VIEW, "Tu rol no puede ver reportes.");
  await assertPosReadable(context, actor.companyId);
  if (!canUseBranch(actor, args.branchId)) throw posRuleError("No trabajas en esta sucursal.", "branch");
  const prisma = posPrisma(context);
  const branch = unwrap(
    await prisma.posBranch.findFirst({ where: { id: args.branchId, companyId: actor.companyId }, select: { id: true, timeZone: true } }),
  ) as { id: string; timeZone: string } | null;
  if (!branch) throw posRuleError("No encontramos esa sucursal.", "no_branch");

  const days = ALLOWED_DAYS.has(args.days ?? 0) ? (args.days as number) : 7;
  const tz = branch.timeZone;
  const today = localToday(tz, new Date());
  const periodStart = shiftDayString(today, -(days - 1));
  const from = localDayStart(periodStart, tz);
  const to = localDayStart(shiftDayString(today, 1), tz);
  const canSeeCost = actor.permissions.has(POS_PERMISSION.COST_VIEW);
  const base = [actor.companyId, branch.id, tz, POS_SALE_STATUS.PAID, from, to] as const;
  const previousFrom = localDayStart(shiftDayString(periodStart, -days), tz);
  const both = [actor.companyId, branch.id, tz, POS_SALE_STATUS.PAID, from, to, previousFrom] as const;
  const BOTH_WHERE = `s."company" = $1::text AND s."branch" = $2::text AND s."status" = $4::text AND s."createdAt" >= $7 AND s."createdAt" < $6`;
  const WHERE = `s."company" = $1::text AND s."branch" = $2::text AND s."status" = $4::text AND s."createdAt" >= $5 AND s."createdAt" < $6`;

  const [dayRows, costRows, heatRows, categoryRows, owed, saleSummary, unitSummary, topRows, recent, serviceRows] = await Promise.all([
    prisma.$queryRawUnsafe(
      `SELECT to_char(${LOCAL}, 'YYYY-MM-DD') AS "day", COALESCE(SUM(s."totalCents"), 0)::int AS "totalCents",
         COUNT(*)::int AS "salesCount", (COUNT(*) FILTER (WHERE s."customer" IS NOT NULL))::int AS "withCustomerCount"
       FROM "PosSale" s WHERE ${WHERE} GROUP BY 1`,
      ...base,
    ),
    // Prices and costs are both typed with VAT, so profit takes it out of both. IEPS stays in: a
    // shop that resells to the public does not get it back.
    canSeeCost
      ? prisma.$queryRawUnsafe(
          `SELECT to_char(${LOCAL}, 'YYYY-MM-DD') AS "day", COALESCE(SUM(i."lineTotalCents"), 0)::int AS "salesCents",
             COALESCE(ROUND(SUM(i."lineTotalCents"::numeric * 10000 / (10000 + i."taxBps"))), 0)::int AS "netSalesCents",
             COALESCE(ROUND(SUM((i."lineTotalCents" - i."unitCostCents"::numeric * i."quantityMilli" / 1000) * 10000 / (10000 + i."taxBps"))), 0)::int AS "profitCents"
           FROM "PosSaleItem" i JOIN "PosSale" s ON s."id" = i."sale"
           WHERE ${WHERE} AND i."unitCostCents" > 0 GROUP BY 1`,
          ...base,
        )
      : Promise.resolve([]),
    prisma.$queryRawUnsafe(
      `SELECT EXTRACT(ISODOW FROM ${LOCAL})::int AS "weekday", EXTRACT(HOUR FROM ${LOCAL})::int AS "hour",
         COALESCE(SUM(s."totalCents"), 0)::int AS "totalCents", COUNT(*)::int AS "salesCount"
       FROM "PosSale" s WHERE ${WHERE} GROUP BY 1, 2`,
      ...base,
    ),
    prisma.$queryRawUnsafe(
      `SELECT COALESCE(NULLIF(c."name", ''), 'Sin categoría') AS "name", COALESCE(SUM(i."lineTotalCents"), 0)::int AS "totalCents"
       FROM "PosSaleItem" i JOIN "PosSale" s ON s."id" = i."sale"
       LEFT JOIN "PosVariant" v ON v."id" = i."variant"
       LEFT JOIN "PosProduct" p ON p."id" = v."product"
       LEFT JOIN "PosCategory" c ON c."id" = p."category"
       WHERE ${WHERE} GROUP BY 1 ORDER BY 2 DESC LIMIT 50`,
      ...base,
    ),
    prisma.posCustomer.aggregate({
      where: { companyId: actor.companyId, isActive: true, balanceCents: { gt: 0 } },
      _sum: { balanceCents: true },
      _count: { _all: true },
    }),
    prisma.$queryRawUnsafe(
      `SELECT (s."createdAt" >= $5) AS "current", COUNT(*)::int AS "salesCount", COUNT(DISTINCT s."customer")::int AS "customers"
       FROM "PosSale" s WHERE ${BOTH_WHERE} AND ($3::text IS NOT NULL) GROUP BY 1`,
      ...both,
    ),
    prisma.$queryRawUnsafe(
      `SELECT (s."createdAt" >= $5) AS "current",
         COALESCE(SUM(CASE WHEN i."unit" IN ('kg', 'g', 'l', 'm') THEN 1000 ELSE i."quantityMilli" END), 0)::int AS "unitsMilli"
       FROM "PosSaleItem" i JOIN "PosSale" s ON s."id" = i."sale"
       WHERE ${BOTH_WHERE} AND ($3::text IS NOT NULL) GROUP BY 1`,
      ...both,
    ),
    prisma.$queryRawUnsafe(
      `SELECT i."variant" AS "variantId", MAX(i."name") AS "name", MAX(i."unit") AS "unit",
         COALESCE(SUM(i."quantityMilli"), 0)::int AS "quantityMilli", COALESCE(SUM(i."lineTotalCents"), 0)::int AS "totalCents"
       FROM "PosSaleItem" i JOIN "PosSale" s ON s."id" = i."sale"
       WHERE ${WHERE} GROUP BY i."variant" ORDER BY 5 DESC LIMIT 5`,
      ...base,
    ),
    prisma.posSale.findMany({
      where: { companyId: actor.companyId, branchId: branch.id },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: { id: true, folio: true, status: true, totalCents: true, createdAt: true, customer: { select: { name: true } } },
    }),
    prisma.posServicePayment.aggregate({
      where: { companyId: actor.companyId, branchId: branch.id, status: POS_SERVICE_STATUS.APPROVED, createdAt: { gte: from, lt: to } },
      _sum: { amountCents: true, feeCents: true, commissionCents: true, providerCostCents: true },
      _count: { _all: true },
    }),
  ]);
  const svc = unwrap(serviceRows) as {
    _sum: { amountCents: number | null; feeCents: number | null; commissionCents: number | null; providerCostCents: number | null };
    _count: { _all: number };
  };

  const byDay = new Map((unwrap(dayRows) as any[]).map((r) => [r.day, r]));
  const costByDay = new Map((unwrap(costRows) as any[]).map((r) => [r.day, r]));
  const owedRow = unwrap(owed) as { _sum: { balanceCents: number | null }; _count: { _all: number } };
  const sales = unwrap(saleSummary) as Array<{ current: boolean; salesCount: number; customers: number }>;
  const units = unwrap(unitSummary) as Array<{ current: boolean; unitsMilli: number }>;
  const pick = <T extends { current: boolean }>(rows: T[], current: boolean) => rows.find((r) => r.current === current);
  return {
    summary: {
      salesCount: pick(sales, true)?.salesCount ?? 0,
      previousSalesCount: pick(sales, false)?.salesCount ?? 0,
      customers: pick(sales, true)?.customers ?? 0,
      previousCustomers: pick(sales, false)?.customers ?? 0,
      unitsMilli: pick(units, true)?.unitsMilli ?? 0,
      previousUnitsMilli: pick(units, false)?.unitsMilli ?? 0,
    },
    topProducts: (unwrap(topRows) as any[]).map((r) => ({ ...r, name: r.name || "Sin nombre", unit: r.unit || "pz" })),
    recentSales: (unwrap(recent) as any[]).map((r) => ({
      id: r.id,
      folio: r.folio,
      status: r.status,
      totalCents: r.totalCents,
      customerName: r.customer?.name ?? null,
      createdAt: new Date(r.createdAt).toISOString(),
    })),
    days: Array.from({ length: days }, (_, i) => {
      const day = shiftDayString(periodStart, i);
      const row = byDay.get(day);
      const cost = costByDay.get(day);
      return {
        day,
        totalCents: row?.totalCents ?? 0,
        salesCount: row?.salesCount ?? 0,
        withCustomerCount: row?.withCustomerCount ?? 0,
        costedSalesCents: canSeeCost ? cost?.salesCents ?? 0 : null,
        costedNetSalesCents: canSeeCost ? cost?.netSalesCents ?? 0 : null,
        profitCents: canSeeCost ? cost?.profitCents ?? 0 : null,
      };
    }),
    heat: unwrap(heatRows) as any[],
    categories: unwrap(categoryRows) as any[],
    canSeeCost,
    receivableCents: owedRow._sum.balanceCents ?? 0,
    customersOwing: owedRow._count._all,
    services: {
      count: svc._count._all,
      collectedCents: (svc._sum.amountCents ?? 0) + (svc._sum.feeCents ?? 0),
      feesCents: svc._sum.feeCents ?? 0,
      profitCents: canSeeCost ? (svc._sum.feeCents ?? 0) + (svc._sum.commissionCents ?? 0) - (svc._sum.providerCostCents ?? 0) : null,
    },
  };
}

resolver.posDashboardInsights = insights as any;

export default { typeDefs, definition, resolver };
