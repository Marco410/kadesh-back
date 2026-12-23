-- The store asks for services, Kadesh activates it, and the accounts it deposits to. Existing stores stay locked until activated.
ALTER TABLE "PosServiceAccount" ADD COLUMN IF NOT EXISTS "activatedAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "depositRechargesBank" TEXT,
ADD COLUMN IF NOT EXISTS "depositRechargesClabe" TEXT,
ADD COLUMN IF NOT EXISTS "depositRechargesHolder" TEXT,
ADD COLUMN IF NOT EXISTS "depositServicesBank" TEXT,
ADD COLUMN IF NOT EXISTS "depositServicesClabe" TEXT,
ADD COLUMN IF NOT EXISTS "depositServicesHolder" TEXT,
ADD COLUMN IF NOT EXISTS "requestEmail" TEXT,
ADD COLUMN IF NOT EXISTS "requestName" TEXT,
ADD COLUMN IF NOT EXISTS "requestedAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "reviewStartedAt" TIMESTAMP(3);
