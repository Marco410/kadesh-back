import { POS_STOCK_MOVEMENT_TYPE } from "../../models/Pos/constants";
import { unwrap } from "./errors";

/**
 * Hand-made stock changes (adjustments, counts, initial stock of an import), in ONE SQL
 * statement for the whole batch: lock and update the existing rows, insert the missing ones and
 * write one kárdex movement per line with the real delta. `mode`:
 * - "set": the line's value is what was counted (the delta is worked out against the locked row);
 * - "add": the line's value is added (negative takes away).
 * Lines with a zero delta write nothing.
 */

export type StockChangeLine = { variantId: string; valueMilli: number; unitCostCents: number };

export type StockChangeInput = {
  companyId: string;
  branchId: string;
  mode: "set" | "add";
  type: (typeof POS_STOCK_MOVEMENT_TYPE)[keyof typeof POS_STOCK_MOVEMENT_TYPE];
  reason: string;
  note: string;
  staffId: string | null;
  lines: StockChangeLine[];
  /** The values are a real count (or a known initial stock): the rows stop being "sin contar". */
  markCounted?: boolean;
};

// The old quantity is read in the UPDATE's own FROM (locked with FOR UPDATE), because a separate
// locking CTE would not see rows the same statement already changed. Variants without a row yet
// are inserted (old = 0); if another request inserts the same row at that instant, that line is
// skipped and the caller sees it missing from the result.
const STOCK_CHANGE_SQL = `
WITH
input AS (
  SELECT * FROM jsonb_to_recordset($1::jsonb) AS i("variant" text, "value" int, "cost" int)
),
upd AS (
  UPDATE "PosStock" st
  SET "quantityMilli" = CASE WHEN $4::text = 'set' THEN o."value" ELSE o."old" + o."value" END,
      "updatedAt" = now(),
      "countedAt" = CASE WHEN $9::boolean THEN now() ELSE st."countedAt" END
  FROM (
    SELECT s2."id", s2."variant", s2."quantityMilli" AS "old", input."value"
    FROM "PosStock" s2 JOIN input ON input."variant" = s2."variant"
    WHERE s2."branch" = $2::text
    FOR UPDATE OF s2
  ) o
  WHERE st."id" = o."id"
  RETURNING st."variant", st."quantityMilli", o."old"
),
ins AS (
  INSERT INTO "PosStock" ("id", "company", "variant", "branch", "quantityMilli", "minMilli", "updatedAt", "countedAt")
  SELECT gen_random_uuid()::text, $3::text, input."variant", $2::text, input."value", 0, now(),
    CASE WHEN $9::boolean THEN now() ELSE NULL END
  FROM input
  WHERE NOT EXISTS (SELECT 1 FROM "PosStock" x WHERE x."variant" = input."variant" AND x."branch" = $2::text)
  ON CONFLICT ("variant", "branch") DO NOTHING
  RETURNING "variant", "quantityMilli", 0 AS "old"
),
changed AS (
  SELECT "variant", "quantityMilli", "old" FROM upd
  UNION ALL
  SELECT "variant", "quantityMilli", "old" FROM ins
),
moves AS (
  INSERT INTO "PosStockMovement" (
    "id", "company", "type", "quantityMilli", "resultingMilli", "unitCostCents",
    "variant", "branch", "staff", "reason", "note"
  )
  SELECT gen_random_uuid()::text, $3::text, $5::text,
    c."quantityMilli" - c."old", c."quantityMilli", input."cost",
    c."variant", $2::text, $6::text, $7::text, $8::text
  FROM changed c JOIN input ON input."variant" = c."variant"
  WHERE c."quantityMilli" - c."old" <> 0
  RETURNING "variant", "quantityMilli", "resultingMilli"
)
SELECT "variant", "quantityMilli" AS "deltaMilli", "resultingMilli" FROM moves
`;

export async function applyStockChange(
  prisma: any,
  input: StockChangeInput,
): Promise<Array<{ variant: string; deltaMilli: number; resultingMilli: number }>> {
  if (!input.lines.length) return [];
  // One line per variant (the last one wins for "set", they add up for "add").
  const merged = new Map<string, StockChangeLine>();
  for (const line of input.lines) {
    const prev = merged.get(line.variantId);
    merged.set(
      line.variantId,
      input.mode === "add" && prev ? { ...line, valueMilli: prev.valueMilli + line.valueMilli } : line,
    );
  }
  const json = [...merged.values()].map((l) => ({ variant: l.variantId, value: l.valueMilli, cost: l.unitCostCents }));
  return unwrap(
    await prisma.$queryRawUnsafe(
      STOCK_CHANGE_SQL,
      JSON.stringify(json),
      input.branchId,
      input.companyId,
      input.mode,
      input.type,
      input.staffId,
      input.reason,
      input.note,
      !!input.markCounted,
    ),
  ) as Array<{ variant: string; deltaMilli: number; resultingMilli: number }>;
}
