-- What the provider answers to a sale (sale number, code to redeem, date), the balance before and after it,
-- and the index that finds the same number operated minutes ago.
ALTER TABLE "PosServicePayment" ADD COLUMN IF NOT EXISTS "balanceAfterCents" INTEGER,
ADD COLUMN IF NOT EXISTS "balanceBeforeCents" INTEGER,
ADD COLUMN IF NOT EXISTS "providerDate" TEXT,
ADD COLUMN IF NOT EXISTS "providerSaleId" TEXT,
ADD COLUMN IF NOT EXISTS "redeemCode" TEXT,
ADD COLUMN IF NOT EXISTS "resolvedAfterClose" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS "PosServicePayment_company_reference_createdAt_idx" ON "PosServicePayment"("company", "reference", "createdAt");
