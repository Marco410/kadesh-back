-- The store's sign-in to the top-ups portal, for Kadesh's team only. The password is stored encrypted.
ALTER TABLE "PosServiceAccount" ADD COLUMN     "portalBankReference" TEXT,
ADD COLUMN     "portalPasswordEnc" TEXT,
ADD COLUMN     "portalPasswordSetAt" TIMESTAMP(3),
ADD COLUMN     "portalUsername" TEXT;
