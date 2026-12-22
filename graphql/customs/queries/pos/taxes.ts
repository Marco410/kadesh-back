import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_DEFAULT_TIME_ZONE } from "../../../../models/Pos/constants";
import { POS_PERMISSION } from "../../../../models/Pos/permissions";
import { requirePosActor, requirePosPermission } from "../../../../utils/pos/actor";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import { isDayString, localDayStart, shiftDayString } from "../../../../utils/pos/time";

/**
 * posVatReport (`reports.view`): the paid sales of a period by month and VAT rate, for the
 * declaration: base (without taxes), IEPS, IVA and total. Returned products come out in the
 * same proportion as their line. Months and days in the business's first branch's time zone,
 * at most 366 days. One aggregate query over the sale lines (indexed by sale date).
 */

const typeDefs = `
  type PosVatReportRow {
    "YYYY-MM"
    month: String!
    "Basis points of VAT: 1600, 800 or 0."
    taxBps: Int!
    "Exempt, as opposed to 0 %."
    exempt: Boolean!
    salesCount: Int!
    baseCents: Int!
    iepsCents: Int!
    vatCents: Int!
    totalCents: Int!
  }
`;

const definition = `
  posVatReport(from: String!, to: String!): [PosVatReportRow!]!
`;

const MAX_DAYS = 366;

const REPORT_SQL = `
WITH l AS (
  SELECT
    to_char(s."createdAt" AT TIME ZONE $4::text, 'YYYY-MM') AS "month",
    i."taxBps", i."vatExempt", i."sale",
    -- What is left after returns, in the line's own proportion.
    (i."quantityMilli" - i."returnedMilli")::numeric / NULLIF(i."quantityMilli", 0) AS "share",
    i."lineTotalCents", i."taxCents", i."iepsCents"
  FROM "PosSaleItem" i
  JOIN "PosSale" s ON s."id" = i."sale"
  WHERE s."company" = $1::text AND s."status" = 'paid'
    AND s."createdAt" >= $2::timestamptz AND s."createdAt" < $3::timestamptz
)
SELECT "month", "taxBps", "vatExempt" AS "exempt",
  count(DISTINCT "sale")::int AS "salesCount",
  COALESCE(ROUND(SUM("lineTotalCents" * "share")), 0)::int AS "totalCents",
  COALESCE(ROUND(SUM("taxCents" * "share")), 0)::int AS "taxCents",
  COALESCE(ROUND(SUM("iepsCents" * "share")), 0)::int AS "iepsCents"
FROM l
WHERE "share" > 0
GROUP BY "month", "taxBps", "vatExempt"
ORDER BY "month", "vatExempt", "taxBps" DESC
`;

const resolver = {
  posVatReport: async (_root: unknown, { from, to }: { from: string; to: string }, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.REPORTS_VIEW, "Tu rol no puede ver reportes.");
    if (!isDayString(from) || !isDayString(to) || from > to) throw posRuleError("Revisa las fechas.", "bad_dates");
    const prisma = posPrisma(context);
    const branch = unwrap(
      await prisma.posBranch.findFirst({ where: { companyId: actor.companyId }, orderBy: { createdAt: "asc" }, select: { timeZone: true } }),
    ) as { timeZone: string | null } | null;
    const timeZone = branch?.timeZone || POS_DEFAULT_TIME_ZONE;
    const gte = localDayStart(from, timeZone);
    const lt = localDayStart(shiftDayString(to, 1), timeZone);
    if (lt.getTime() - gte.getTime() > MAX_DAYS * 24 * 3600_000) throw posRuleError("Elige hasta un año.", "range_too_long");

    const rows = unwrap(await prisma.$queryRawUnsafe(REPORT_SQL, actor.companyId, gte, lt, timeZone)) as Array<{
      month: string;
      taxBps: number;
      exempt: boolean;
      salesCount: number;
      totalCents: number;
      taxCents: number;
      iepsCents: number;
    }>;
    return rows.map((r) => ({
      month: r.month,
      taxBps: r.taxBps,
      exempt: !!r.exempt,
      salesCount: r.salesCount,
      totalCents: r.totalCents,
      baseCents: r.totalCents - r.taxCents,
      iepsCents: r.iepsCents,
      vatCents: r.taxCents - r.iepsCents,
    }));
  },
};

export default { typeDefs, definition, resolver };
