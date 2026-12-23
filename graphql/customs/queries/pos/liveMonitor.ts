import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_SALE_STATUS } from "../../../../models/Pos/constants";
import { POS_PERMISSION } from "../../../../models/Pos/permissions";
import { canUseBranch, requirePosActor, requirePosPermission } from "../../../../utils/pos/actor";
import { assertPosReadable } from "../../../../utils/pos/app";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import { expectedCashByShift } from "../../../../utils/pos/shifts";
import { localDayStart, localToday, shiftDayString } from "../../../../utils/pos/time";

/**
 * posLiveMonitor: how today is going in one branch, on one screen.
 *
 * The panel asks for it when the screen opens, when its tab comes back and every 60 s while the
 * tab is visible, so it stays small: 8 bounded queries in parallel plus the cash of the open
 * shifts (1 query for all of them). Worst case about 180 rows.
 *
 * `cost.view` decides the profit; `cash.viewExpected` the cash in the drawer and its movements
 * (a blind cut must not be readable from here).
 */

const RECENT_SALES = 12;
const MAX_SHIFTS = 20;
const CASH_MOVEMENTS = 8;
const LOW_STOCK = 6;

const typeDefs = `
  type PosLiveSale {
    id: ID!
    folio: String!
    status: String!
    totalCents: Int!
    createdAt: String!
    staffName: String
    shiftId: ID
    "Lines of the ticket."
    itemCount: Int!
    methods: [String!]!
  }

  type PosLiveShift {
    shiftId: ID!
    registerName: String
    "Who opened the shift."
    staffName: String
    openedAt: String
    "Null without cash.viewExpected."
    openingCashCents: Int
    "Null without cash.viewExpected."
    expectedCashCents: Int
  }

  type PosLiveCashMovement {
    id: ID!
    type: String!
    amountCents: Int!
    reason: String
    staffName: String
    createdAt: String!
  }

  type PosLiveMonitor {
    branchId: ID!
    timeZone: String!
    today: String!
    updatedAt: String!
    salesCount: Int!
    totalCents: Int!
    lastWeekDay: String!
    lastWeekSoFarCents: Int!
    hours: [PosDashboardHour!]!
    canSeeCost: Boolean!
    "Only with cost.view: profit of the lines that have a cost, without VAT."
    profitCents: Int
    "Only with cost.view: cost of those same lines, without VAT."
    costCents: Int
    byMethod: [PosMethodTotal!]!
    "The latest sales, cancelled ones included; they may be from a day before."
    recentSales: [PosLiveSale!]!
    "Today's top 5 by amount."
    topProducts: [PosInsightProduct!]!
    openShifts: [PosLiveShift!]!
    canSeeCash: Boolean!
    "Today's latest cash in and out. Empty without cash.viewExpected."
    cashMovements: [PosLiveCashMovement!]!
    lowStock: [PosLowStockRow!]!
    lowStockCount: Int!
  }
`;

const definition = `
  posLiveMonitor(branchId: ID!): PosLiveMonitor!
`;

const iso = (value: Date | string) => new Date(value).toISOString();

const resolver = {
  posLiveMonitor: async (_root: unknown, args: { branchId: string }, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.REPORTS_VIEW, "Tu rol no puede ver reportes.");
    await assertPosReadable(context, actor.companyId);
    if (!canUseBranch(actor, args.branchId)) throw posRuleError("No trabajas en esta sucursal.", "branch");
    const prisma = posPrisma(context);
    const branch = unwrap(
      await prisma.posBranch.findFirst({ where: { id: args.branchId, companyId: actor.companyId }, select: { id: true, timeZone: true } }),
    ) as { id: string; timeZone: string } | null;
    if (!branch) throw posRuleError("No encontramos esa sucursal.", "no_branch");

    const canSeeCost = actor.permissions.has(POS_PERMISSION.COST_VIEW);
    const canSeeCash = actor.permissions.has(POS_PERMISSION.CASH_VIEW_EXPECTED);
    const tz = branch.timeZone;
    const now = new Date();
    const today = localToday(tz, now);
    const todayStart = localDayStart(today, tz);
    const lastWeekDay = shiftDayString(today, -7);
    const where = { companyId: actor.companyId, branchId: branch.id };
    const base = [actor.companyId, branch.id, POS_SALE_STATUS.PAID, todayStart] as const;
    const TODAY = `s."company" = $1::text AND s."branch" = $2::text AND s."status" = $3::text AND s."createdAt" >= $4`;

    const [hourRows, costRows, methodRows, topRows, sales, shiftRows, movements, stockRows] = await Promise.all([
      prisma.$queryRawUnsafe(
        `SELECT (s."createdAt" >= $4) AS "isToday",
           EXTRACT(HOUR FROM (s."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE $5::text))::int AS "hour",
           COALESCE(SUM(s."totalCents"), 0)::int AS "totalCents", COUNT(*)::int AS "count",
           COALESCE(SUM(s."totalCents") FILTER (WHERE s."createdAt" < $8), 0)::int AS "soFarCents"
         FROM "PosSale" s
         WHERE s."company" = $1::text AND s."branch" = $2::text AND s."status" = $3::text
           AND (s."createdAt" >= $4 OR (s."createdAt" >= $6 AND s."createdAt" < $7))
         GROUP BY 1, 2`,
        ...base,
        tz,
        localDayStart(lastWeekDay, tz),
        localDayStart(shiftDayString(lastWeekDay, 1), tz),
        new Date(now.getTime() - 7 * 86_400_000),
      ),
      // Same rule as posDashboardInsights: VAT out of the price and of the cost.
      canSeeCost
        ? prisma.$queryRawUnsafe(
            `SELECT COALESCE(ROUND(SUM((i."lineTotalCents" - i."unitCostCents"::numeric * i."quantityMilli" / 1000) * 10000 / (10000 + i."taxBps"))), 0)::int AS "profitCents",
               COALESCE(ROUND(SUM((i."unitCostCents"::numeric * i."quantityMilli" / 1000) * 10000 / (10000 + i."taxBps"))), 0)::int AS "costCents"
             FROM "PosSaleItem" i JOIN "PosSale" s ON s."id" = i."sale"
             WHERE ${TODAY} AND i."unitCostCents" > 0`,
            ...base,
          )
        : Promise.resolve([]),
      prisma.$queryRawUnsafe(
        `SELECT p."method", p."provider", COALESCE(SUM(p."amountCents" - p."changeCents"), 0)::int AS "netCents", COUNT(*)::int AS "count"
         FROM "PosPayment" p JOIN "PosSale" s ON s."id" = p."sale"
         WHERE ${TODAY} GROUP BY 1, 2 ORDER BY 3 DESC`,
        ...base,
      ),
      prisma.$queryRawUnsafe(
        `SELECT i."variant" AS "variantId", MAX(i."name") AS "name", MAX(i."unit") AS "unit",
           COALESCE(SUM(i."quantityMilli"), 0)::int AS "quantityMilli", COALESCE(SUM(i."lineTotalCents"), 0)::int AS "totalCents"
         FROM "PosSaleItem" i JOIN "PosSale" s ON s."id" = i."sale"
         WHERE ${TODAY} GROUP BY i."variant" ORDER BY 5 DESC LIMIT 5`,
        ...base,
      ),
      prisma.posSale.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: RECENT_SALES,
        select: {
          id: true,
          folio: true,
          status: true,
          totalCents: true,
          createdAt: true,
          shiftId: true,
          staff: { select: { displayName: true } },
          payments: { select: { method: true } },
          _count: { select: { items: true } },
        },
      }),
      prisma.posShift.findMany({
        where: { ...where, status: "open" },
        orderBy: { openedAt: "asc" },
        take: MAX_SHIFTS,
        select: { id: true, openedAt: true, openingCashCents: true, register: { select: { name: true } }, staff: { select: { displayName: true } } },
      }),
      canSeeCash
        ? prisma.posCashMovement.findMany({
            where: { companyId: actor.companyId, shift: { branchId: branch.id }, createdAt: { gte: todayStart } },
            orderBy: { createdAt: "desc" },
            take: CASH_MOVEMENTS,
            select: { id: true, type: true, amountCents: true, reason: true, createdAt: true, staff: { select: { displayName: true } } },
          })
        : Promise.resolve([]),
      prisma.$queryRawUnsafe(
        `SELECT v."id" AS "variantId", CASE WHEN v."title" = '' THEN p."name" ELSE p."name" || ' ' || v."title" END AS "name",
           NULLIF(v."sku", '') AS "sku", p."unit", s."quantityMilli", s."minMilli", (COUNT(*) OVER ())::int AS "total"
         FROM "PosStock" s
         JOIN "PosVariant" v ON v."id" = s."variant"
         JOIN "PosProduct" p ON p."id" = v."product"
         WHERE s."company" = $1::text AND s."branch" = $2::text AND s."minMilli" > 0 AND s."quantityMilli" <= s."minMilli"
           AND v."isActive" AND p."isActive"
         ORDER BY (s."quantityMilli"::float / NULLIF(s."minMilli", 0)) ASC, p."name" ASC
         LIMIT $3::int`,
        actor.companyId,
        branch.id,
        LOW_STOCK,
      ),
    ]);

    const shifts = unwrap(shiftRows) as any[];
    const cash = canSeeCash ? await expectedCashByShift(prisma, shifts) : null;

    const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, todayCents: 0, lastWeekCents: 0 }));
    let salesCount = 0;
    let totalCents = 0;
    let lastWeekSoFarCents = 0;
    for (const r of unwrap(hourRows) as Array<{ isToday: boolean; hour: number; totalCents: number; count: number; soFarCents: number }>) {
      if (r.isToday) {
        hours[r.hour].todayCents = r.totalCents;
        salesCount += r.count;
        totalCents += r.totalCents;
      } else {
        hours[r.hour].lastWeekCents = r.totalCents;
        lastWeekSoFarCents += r.soFarCents;
      }
    }
    const cost = (unwrap(costRows) as any[])[0];
    const stock = unwrap(stockRows) as any[];

    return {
      branchId: branch.id,
      timeZone: tz,
      today,
      updatedAt: now.toISOString(),
      salesCount,
      totalCents,
      lastWeekDay,
      lastWeekSoFarCents,
      hours,
      canSeeCost,
      profitCents: canSeeCost ? cost?.profitCents ?? 0 : null,
      costCents: canSeeCost ? cost?.costCents ?? 0 : null,
      byMethod: unwrap(methodRows),
      recentSales: (unwrap(sales) as any[]).map((s) => ({
        id: s.id,
        folio: s.folio,
        status: s.status,
        totalCents: s.totalCents,
        createdAt: iso(s.createdAt),
        staffName: s.staff?.displayName ?? null,
        shiftId: s.shiftId,
        itemCount: s._count.items,
        methods: [...new Set((s.payments as any[]).map((p) => p.method))],
      })),
      topProducts: (unwrap(topRows) as any[]).map((r) => ({ ...r, name: r.name || "Sin nombre", unit: r.unit || "pz" })),
      openShifts: shifts.map((s) => ({
        shiftId: s.id,
        registerName: s.register?.name ?? null,
        staffName: s.staff?.displayName ?? null,
        openedAt: s.openedAt ? iso(s.openedAt) : null,
        openingCashCents: canSeeCash ? s.openingCashCents : null,
        expectedCashCents: cash?.get(s.id) ?? null,
      })),
      canSeeCash,
      cashMovements: (unwrap(movements) as any[]).map((m) => ({
        id: m.id,
        type: m.type,
        amountCents: m.amountCents,
        reason: m.reason || null,
        staffName: m.staff?.displayName ?? null,
        createdAt: iso(m.createdAt),
      })),
      lowStock: stock,
      lowStockCount: stock[0]?.total ?? 0,
    };
  },
};

export default { typeDefs, definition, resolver };
