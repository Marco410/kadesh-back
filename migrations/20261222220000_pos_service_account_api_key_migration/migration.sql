-- Each store authenticates with RNP using its own API key, stored encrypted (never readable through the API).
ALTER TABLE "PosServiceAccount" ADD COLUMN     "apiKeyEnc" TEXT,
ADD COLUMN     "apiKeyLast4" TEXT,
ADD COLUMN     "apiKeySetAt" TIMESTAMP(3);
