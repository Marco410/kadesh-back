-- AlterTable
ALTER TABLE "PosRegister" ADD COLUMN     "cardTerminalId" TEXT,
ADD COLUMN     "cardTerminalLabel" TEXT;

-- AlterTable
ALTER TABLE "PosSale" ADD COLUMN     "returnedCents" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "PosSaleItem" ADD COLUMN     "returnedMilli" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "PosPayment" ADD COLUMN     "authorizationCode" TEXT,
ADD COLUMN     "cardBrand" TEXT,
ADD COLUMN     "cardLast4" TEXT,
ADD COLUMN     "provider" TEXT,
ADD COLUMN     "providerOrderId" TEXT,
ADD COLUMN     "providerPaymentId" TEXT,
ADD COLUMN     "providerResponse" JSONB,
ADD COLUMN     "providerStatus" TEXT;

-- CreateTable
CREATE TABLE "PosCardProviderAccount" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "key" TEXT NOT NULL DEFAULT '',
    "provider" TEXT NOT NULL DEFAULT 'mercadopago',
    "status" TEXT NOT NULL DEFAULT 'disconnected',
    "providerUserId" TEXT,
    "accountLabel" TEXT,
    "liveMode" TEXT DEFAULT 'live',
    "accessTokenEnc" TEXT,
    "refreshTokenEnc" TEXT,
    "tokenExpiresAt" TIMESTAMP(3),
    "tokenVersion" INTEGER NOT NULL DEFAULT 0,
    "scope" TEXT,
    "oauthState" TEXT,
    "oauthVerifierEnc" TEXT,
    "oauthStateExpiresAt" TIMESTAMP(3),
    "lastError" TEXT,
    "connectedAt" TIMESTAMP(3),
    "connectedBy" TEXT,
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3),

    CONSTRAINT "PosCardProviderAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosCardCharge" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "account" TEXT,
    "provider" TEXT NOT NULL DEFAULT 'mercadopago',
    "branch" TEXT,
    "register" TEXT,
    "shift" TEXT,
    "staff" TEXT,
    "terminalId" TEXT NOT NULL DEFAULT '',
    "clientUuid" TEXT NOT NULL DEFAULT '',
    "attemptKey" TEXT NOT NULL DEFAULT '',
    "saleId" TEXT NOT NULL DEFAULT '',
    "amountCents" INTEGER NOT NULL,
    "saleTotalCents" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "providerOrderId" TEXT,
    "providerPaymentId" TEXT,
    "providerStatus" TEXT,
    "providerStatusDetail" TEXT,
    "cardLast4" TEXT,
    "cardBrand" TEXT,
    "cardType" TEXT,
    "installments" INTEGER,
    "authorizationCode" TEXT,
    "message" TEXT,
    "cancelRequested" BOOLEAN NOT NULL DEFAULT false,
    "checkout" JSONB,
    "providerRequest" JSONB,
    "providerResponse" JSONB,
    "providerLog" JSONB,
    "finalizeAttempts" INTEGER NOT NULL DEFAULT 0,
    "refundedCents" INTEGER NOT NULL DEFAULT 0,
    "lastCheckedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3),

    CONSTRAINT "PosCardCharge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosSaleReturn" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "sale" TEXT,
    "shift" TEXT,
    "branch" TEXT,
    "register" TEXT,
    "staff" TEXT,
    "authorizedBy" TEXT,
    "cardCharge" TEXT,
    "reason" TEXT NOT NULL DEFAULT '',
    "totalCents" INTEGER NOT NULL,
    "refundMethod" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'done',
    "items" JSONB DEFAULT '[]',
    "providerRefundId" TEXT,
    "providerStatus" TEXT,
    "providerResponse" JSONB,
    "message" TEXT,
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3),

    CONSTRAINT "PosSaleReturn_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PosCardProviderAccount_key_key" ON "PosCardProviderAccount"("key");

-- CreateIndex
CREATE UNIQUE INDEX "PosCardProviderAccount_oauthState_key" ON "PosCardProviderAccount"("oauthState");

-- CreateIndex
CREATE INDEX "PosCardProviderAccount_company_idx" ON "PosCardProviderAccount"("company");

-- CreateIndex
CREATE INDEX "PosCardProviderAccount_providerUserId_idx" ON "PosCardProviderAccount"("providerUserId");

-- CreateIndex
CREATE INDEX "PosCardProviderAccount_connectedBy_idx" ON "PosCardProviderAccount"("connectedBy");

-- CreateIndex
CREATE UNIQUE INDEX "PosCardCharge_saleId_key" ON "PosCardCharge"("saleId");

-- CreateIndex
CREATE UNIQUE INDEX "PosCardCharge_providerOrderId_key" ON "PosCardCharge"("providerOrderId");

-- CreateIndex
CREATE INDEX "PosCardCharge_company_idx" ON "PosCardCharge"("company");

-- CreateIndex
CREATE INDEX "PosCardCharge_account_idx" ON "PosCardCharge"("account");

-- CreateIndex
CREATE INDEX "PosCardCharge_branch_idx" ON "PosCardCharge"("branch");

-- CreateIndex
CREATE INDEX "PosCardCharge_register_idx" ON "PosCardCharge"("register");

-- CreateIndex
CREATE INDEX "PosCardCharge_shift_idx" ON "PosCardCharge"("shift");

-- CreateIndex
CREATE INDEX "PosCardCharge_staff_idx" ON "PosCardCharge"("staff");

-- CreateIndex
CREATE INDEX "PosCardCharge_company_createdAt_idx" ON "PosCardCharge"("company", "createdAt");

-- CreateIndex
CREATE INDEX "PosCardCharge_register_status_idx" ON "PosCardCharge"("register", "status");

-- CreateIndex
CREATE INDEX "PosCardCharge_shift_status_idx" ON "PosCardCharge"("shift", "status");

-- CreateIndex
CREATE INDEX "PosCardCharge_company_clientUuid_idx" ON "PosCardCharge"("company", "clientUuid");

-- CreateIndex
CREATE UNIQUE INDEX "PosCardCharge_company_attemptKey_key" ON "PosCardCharge"("company", "attemptKey");

-- CreateIndex
CREATE INDEX "PosSaleReturn_company_idx" ON "PosSaleReturn"("company");

-- CreateIndex
CREATE INDEX "PosSaleReturn_sale_idx" ON "PosSaleReturn"("sale");

-- CreateIndex
CREATE INDEX "PosSaleReturn_shift_idx" ON "PosSaleReturn"("shift");

-- CreateIndex
CREATE INDEX "PosSaleReturn_branch_idx" ON "PosSaleReturn"("branch");

-- CreateIndex
CREATE INDEX "PosSaleReturn_register_idx" ON "PosSaleReturn"("register");

-- CreateIndex
CREATE INDEX "PosSaleReturn_staff_idx" ON "PosSaleReturn"("staff");

-- CreateIndex
CREATE INDEX "PosSaleReturn_authorizedBy_idx" ON "PosSaleReturn"("authorizedBy");

-- CreateIndex
CREATE INDEX "PosSaleReturn_cardCharge_idx" ON "PosSaleReturn"("cardCharge");

-- CreateIndex
CREATE INDEX "PosSaleReturn_shift_refundMethod_idx" ON "PosSaleReturn"("shift", "refundMethod");

-- CreateIndex
CREATE INDEX "PosSaleReturn_company_createdAt_idx" ON "PosSaleReturn"("company", "createdAt");

-- CreateIndex
CREATE INDEX "PosRegister_cardTerminalId_idx" ON "PosRegister"("cardTerminalId");

-- CreateIndex
CREATE INDEX "PosPayment_providerOrderId_idx" ON "PosPayment"("providerOrderId");

-- AddForeignKey
ALTER TABLE "PosCardProviderAccount" ADD CONSTRAINT "PosCardProviderAccount_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosCardProviderAccount" ADD CONSTRAINT "PosCardProviderAccount_connectedBy_fkey" FOREIGN KEY ("connectedBy") REFERENCES "PosStaff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosCardCharge" ADD CONSTRAINT "PosCardCharge_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosCardCharge" ADD CONSTRAINT "PosCardCharge_account_fkey" FOREIGN KEY ("account") REFERENCES "PosCardProviderAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosCardCharge" ADD CONSTRAINT "PosCardCharge_branch_fkey" FOREIGN KEY ("branch") REFERENCES "PosBranch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosCardCharge" ADD CONSTRAINT "PosCardCharge_register_fkey" FOREIGN KEY ("register") REFERENCES "PosRegister"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosCardCharge" ADD CONSTRAINT "PosCardCharge_shift_fkey" FOREIGN KEY ("shift") REFERENCES "PosShift"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosCardCharge" ADD CONSTRAINT "PosCardCharge_staff_fkey" FOREIGN KEY ("staff") REFERENCES "PosStaff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosSaleReturn" ADD CONSTRAINT "PosSaleReturn_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosSaleReturn" ADD CONSTRAINT "PosSaleReturn_sale_fkey" FOREIGN KEY ("sale") REFERENCES "PosSale"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosSaleReturn" ADD CONSTRAINT "PosSaleReturn_shift_fkey" FOREIGN KEY ("shift") REFERENCES "PosShift"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosSaleReturn" ADD CONSTRAINT "PosSaleReturn_branch_fkey" FOREIGN KEY ("branch") REFERENCES "PosBranch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosSaleReturn" ADD CONSTRAINT "PosSaleReturn_register_fkey" FOREIGN KEY ("register") REFERENCES "PosRegister"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosSaleReturn" ADD CONSTRAINT "PosSaleReturn_staff_fkey" FOREIGN KEY ("staff") REFERENCES "PosStaff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosSaleReturn" ADD CONSTRAINT "PosSaleReturn_authorizedBy_fkey" FOREIGN KEY ("authorizedBy") REFERENCES "PosStaff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosSaleReturn" ADD CONSTRAINT "PosSaleReturn_cardCharge_fkey" FOREIGN KEY ("cardCharge") REFERENCES "PosCardCharge"("id") ON DELETE SET NULL ON UPDATE CASCADE;

