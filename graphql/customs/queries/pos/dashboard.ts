import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_SALE_STATUS } from "../../../../models/Pos/constants";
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
`;

const definition = `
  posDashboard(branchId: ID!, days: Int): PosDashboard!
`;

const ALLOWED_DAYS = new Set([7, 30]);

// "createdAt" is stored as UTC without a zone: read it as UTC, then move it to the branch's zone.
const LOCAL = `(s."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE $3::text)`;

const resolver = {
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

export default { typeDefs, definition, resolver };
