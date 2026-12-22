-- CreateTable
CREATE TABLE "PosServiceAccount" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "key" TEXT NOT NULL DEFAULT '',
    "storeReference" TEXT NOT NULL DEFAULT '',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "rechargeCommissionBps" INTEGER NOT NULL DEFAULT 0,
    "billFeeCents" INTEGER NOT NULL DEFAULT 1000,
    "lowRechargesCents" INTEGER NOT NULL DEFAULT 50000,
    "lowServicesCents" INTEGER NOT NULL DEFAULT 100000,
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3),

    CONSTRAINT "PosServiceAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosServicePayment" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "account" TEXT,
    "branch" TEXT,
    "register" TEXT,
    "shift" TEXT,
    "staff" TEXT,
    "clientUuid" TEXT NOT NULL DEFAULT '',
    "externalId" TEXT NOT NULL DEFAULT '',
    "storeReference" TEXT NOT NULL DEFAULT '',
    "type" TEXT NOT NULL,
    "productId" TEXT NOT NULL DEFAULT '',
    "productName" TEXT NOT NULL DEFAULT '',
    "carrier" TEXT NOT NULL DEFAULT '',
    "reference" TEXT NOT NULL DEFAULT '',
    "amountCents" INTEGER NOT NULL,
    "feeCents" INTEGER NOT NULL DEFAULT 0,
    "providerCostCents" INTEGER NOT NULL DEFAULT 0,
    "commissionCents" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "folio" TEXT,
    "message" TEXT,
    "retryable" BOOLEAN NOT NULL DEFAULT false,
    "needsManualReview" BOOLEAN NOT NULL DEFAULT false,
    "checkAttempts" INTEGER NOT NULL DEFAULT 0,
    "nextCheckAt" TIMESTAMP(3),
    "providerRequest" JSONB,
    "providerResponse" JSONB,
    "providerLog" JSONB,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3),

    CONSTRAINT "PosServicePayment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PosServiceAccount_key_key" ON "PosServiceAccount"("key");

-- CreateIndex
CREATE INDEX "PosServiceAccount_company_idx" ON "PosServiceAccount"("company");

-- CreateIndex
CREATE UNIQUE INDEX "PosServicePayment_externalId_key" ON "PosServicePayment"("externalId");

-- CreateIndex
CREATE INDEX "PosServicePayment_company_idx" ON "PosServicePayment"("company");

-- CreateIndex
CREATE INDEX "PosServicePayment_account_idx" ON "PosServicePayment"("account");

-- CreateIndex
CREATE INDEX "PosServicePayment_branch_idx" ON "PosServicePayment"("branch");

-- CreateIndex
CREATE INDEX "PosServicePayment_register_idx" ON "PosServicePayment"("register");

-- CreateIndex
CREATE INDEX "PosServicePayment_shift_idx" ON "PosServicePayment"("shift");

-- CreateIndex
CREATE INDEX "PosServicePayment_staff_idx" ON "PosServicePayment"("staff");

-- CreateIndex
CREATE INDEX "PosServicePayment_company_createdAt_idx" ON "PosServicePayment"("company", "createdAt");

-- CreateIndex
CREATE INDEX "PosServicePayment_status_nextCheckAt_idx" ON "PosServicePayment"("status", "nextCheckAt");

-- CreateIndex
CREATE UNIQUE INDEX "PosServicePayment_company_clientUuid_key" ON "PosServicePayment"("company", "clientUuid");

-- AddForeignKey
ALTER TABLE "PosServiceAccount" ADD CONSTRAINT "PosServiceAccount_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosServicePayment" ADD CONSTRAINT "PosServicePayment_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosServicePayment" ADD CONSTRAINT "PosServicePayment_account_fkey" FOREIGN KEY ("account") REFERENCES "PosServiceAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosServicePayment" ADD CONSTRAINT "PosServicePayment_branch_fkey" FOREIGN KEY ("branch") REFERENCES "PosBranch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosServicePayment" ADD CONSTRAINT "PosServicePayment_register_fkey" FOREIGN KEY ("register") REFERENCES "PosRegister"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosServicePayment" ADD CONSTRAINT "PosServicePayment_shift_fkey" FOREIGN KEY ("shift") REFERENCES "PosShift"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosServicePayment" ADD CONSTRAINT "PosServicePayment_staff_fkey" FOREIGN KEY ("staff") REFERENCES "PosStaff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

