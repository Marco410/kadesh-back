-- AlterTable
ALTER TABLE "PosProduct" ADD COLUMN     "vatExempt" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "PosSale" ADD COLUMN     "iepsCents" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "PosSaleItem" ADD COLUMN     "iepsCents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "vatExempt" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "PosBusinessSettings" ADD COLUMN     "defaultVatBps" INTEGER NOT NULL DEFAULT 1600,
ADD COLUMN     "vatMode" TEXT NOT NULL DEFAULT 'itemized';


-- Backfill: past sales kept IEPS inside "taxCents" without the part apart. Same math as
-- utils/pos/money.ts splitIncludedTax (IEPS on the base). Only lines with IEPS; safe to rerun.
UPDATE "PosSaleItem"
SET "iepsCents" = LEAST(
  "taxCents",
  ROUND(ROUND("lineTotalCents" / ((1 + "iepsBps" / 10000.0) * (1 + "taxBps" / 10000.0))) * "iepsBps" / 10000.0)
)::int
WHERE "iepsBps" > 0 AND "lineTotalCents" > 0 AND "iepsCents" = 0;

UPDATE "PosSale" s
SET "iepsCents" = x."ieps"
FROM (
  SELECT "sale", SUM("iepsCents")::int AS "ieps" FROM "PosSaleItem" WHERE "iepsCents" > 0 GROUP BY "sale"
) x
WHERE s."id" = x."sale" AND s."iepsCents" = 0;
