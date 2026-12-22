-- AlterTable
ALTER TABLE "SaasCompanyCreditPeriod" ADD COLUMN     "posAllowance" INTEGER DEFAULT 0,
ADD COLUMN     "posCycleCredits" INTEGER DEFAULT 0,
ADD COLUMN     "posCycleStart" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "SaasCredit" ADD COLUMN     "app" TEXT NOT NULL DEFAULT 'negocios';

-- AlterTable
ALTER TABLE "SaasPlan" ADD COLUMN     "app" TEXT NOT NULL DEFAULT 'negocios',
ADD COLUMN     "posTier" TEXT;

-- CreateTable
CREATE TABLE "SaasCompanyApp" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "app" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'trial',
    "trialEndsAt" TIMESTAMP(3),
    "graceEndsAt" TIMESTAMP(3),
    "planName" TEXT NOT NULL DEFAULT '',
    "plan" TEXT,
    "planCost" DOUBLE PRECISION,
    "planFrequency" TEXT NOT NULL DEFAULT '',
    "planCurrency" TEXT NOT NULL DEFAULT '',
    "planStripePriceId" TEXT NOT NULL DEFAULT '',
    "billingUser" TEXT,
    "paymentMethod" TEXT,
    "stripeCustomerId" TEXT,
    "stripeSubscriptionId" TEXT,
    "currentPeriodEnd" TIMESTAMP(3),
    "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
    "activatedAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "creditsAnchorAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SaasCompanyApp_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosBranch" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "name" TEXT NOT NULL DEFAULT '',
    "address" TEXT NOT NULL DEFAULT '',
    "phone" TEXT NOT NULL DEFAULT '',
    "timeZone" TEXT NOT NULL DEFAULT 'America/Mexico_City',
    "folioSeries" TEXT NOT NULL DEFAULT 'A',
    "nextFolio" INTEGER NOT NULL DEFAULT 1,
    "ticketHeader" TEXT NOT NULL DEFAULT '',
    "ticketFooter" TEXT NOT NULL DEFAULT '',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "quickKeys" JSONB DEFAULT '[]',
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PosBranch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosRegister" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "branch" TEXT,
    "name" TEXT NOT NULL DEFAULT '',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PosRegister_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosRole" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "name" TEXT NOT NULL DEFAULT '',
    "key" TEXT,
    "permissions" JSONB DEFAULT '[]',
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PosRole_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosStaff" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "displayName" TEXT NOT NULL DEFAULT '',
    "role" TEXT,
    "user" TEXT,
    "pinLookup" TEXT,
    "pinSetAt" TIMESTAMP(3),
    "maxDiscountPercent" INTEGER DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PosStaff_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosCategory" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "name" TEXT NOT NULL DEFAULT '',
    "color" TEXT NOT NULL DEFAULT '',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PosCategory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosBrand" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "name" TEXT NOT NULL DEFAULT '',
    "color" TEXT NOT NULL DEFAULT '',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PosBrand_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosProduct" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "name" TEXT NOT NULL DEFAULT '',
    "nameSearch" TEXT NOT NULL DEFAULT '',
    "description" TEXT NOT NULL DEFAULT '',
    "type" TEXT NOT NULL DEFAULT 'piece',
    "unit" TEXT NOT NULL DEFAULT 'pz',
    "taxBps" INTEGER NOT NULL DEFAULT 1600,
    "iepsBps" INTEGER NOT NULL DEFAULT 0,
    "satProductKey" TEXT NOT NULL DEFAULT '',
    "satUnitKey" TEXT NOT NULL DEFAULT '',
    "sellWithoutStock" BOOLEAN NOT NULL DEFAULT false,
    "image_id" TEXT,
    "image_filesize" INTEGER,
    "image_width" INTEGER,
    "image_height" INTEGER,
    "image_extension" TEXT,
    "category" TEXT,
    "brand" TEXT,
    "needsReview" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3),

    CONSTRAINT "PosProduct_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosVariant" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "product" TEXT,
    "title" TEXT NOT NULL DEFAULT '',
    "options" JSONB,
    "sku" TEXT,
    "priceCents" INTEGER NOT NULL DEFAULT 0,
    "costCents" INTEGER DEFAULT 0,
    "order" INTEGER DEFAULT 1,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3),

    CONSTRAINT "PosVariant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosBarcode" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "code" TEXT NOT NULL DEFAULT '',
    "variant" TEXT,
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PosBarcode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosStock" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "variant" TEXT,
    "branch" TEXT,
    "quantityMilli" INTEGER NOT NULL DEFAULT 0,
    "minMilli" INTEGER DEFAULT 0,
    "maxMilli" INTEGER,
    "countedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3),

    CONSTRAINT "PosStock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosStockMovement" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "type" TEXT NOT NULL,
    "quantityMilli" INTEGER NOT NULL,
    "resultingMilli" INTEGER NOT NULL,
    "unitCostCents" INTEGER DEFAULT 0,
    "reason" TEXT NOT NULL DEFAULT '',
    "note" TEXT NOT NULL DEFAULT '',
    "needsReview" BOOLEAN NOT NULL DEFAULT false,
    "variant" TEXT,
    "branch" TEXT,
    "staff" TEXT,
    "authorizedBy" TEXT,
    "sale" TEXT,
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PosStockMovement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosShift" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "branch" TEXT,
    "register" TEXT,
    "staff" TEXT,
    "closedBy" TEXT,
    "status" TEXT NOT NULL DEFAULT 'open',
    "openKey" TEXT,
    "openedAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),
    "openingCashCents" INTEGER NOT NULL DEFAULT 0,
    "expectedCashCents" INTEGER,
    "countedCashCents" INTEGER,
    "differenceCents" INTEGER,
    "closingNote" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "PosShift_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosCashMovement" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "shift" TEXT,
    "type" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "reason" TEXT NOT NULL DEFAULT '',
    "staff" TEXT,
    "authorizedBy" TEXT,
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PosCashMovement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosSale" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "folio" TEXT NOT NULL DEFAULT '',
    "clientUuid" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'paid',
    "subtotalCents" INTEGER NOT NULL DEFAULT 0,
    "taxCents" INTEGER NOT NULL DEFAULT 0,
    "discountCents" INTEGER NOT NULL DEFAULT 0,
    "totalCents" INTEGER NOT NULL DEFAULT 0,
    "changeCents" INTEGER NOT NULL DEFAULT 0,
    "branch" TEXT,
    "register" TEXT,
    "shift" TEXT,
    "staff" TEXT,
    "authorizedBy" TEXT,
    "customer" TEXT,
    "loyaltyRedeemed" BOOLEAN NOT NULL DEFAULT false,
    "cancelledAt" TIMESTAMP(3),
    "cancelReason" TEXT NOT NULL DEFAULT '',
    "cancelledBy" TEXT,
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PosSale_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosSaleItem" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "sale" TEXT,
    "variant" TEXT,
    "name" TEXT NOT NULL DEFAULT '',
    "sku" TEXT NOT NULL DEFAULT '',
    "unit" TEXT NOT NULL DEFAULT '',
    "quantityMilli" INTEGER NOT NULL,
    "unitPriceCents" INTEGER NOT NULL,
    "unitCostCents" INTEGER DEFAULT 0,
    "taxBps" INTEGER DEFAULT 0,
    "iepsBps" INTEGER DEFAULT 0,
    "discountCents" INTEGER DEFAULT 0,
    "taxCents" INTEGER DEFAULT 0,
    "lineTotalCents" INTEGER NOT NULL,

    CONSTRAINT "PosSaleItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosPayment" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "sale" TEXT,
    "shift" TEXT,
    "method" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "changeCents" INTEGER NOT NULL DEFAULT 0,
    "reference" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PosPayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosCustomer" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "name" TEXT NOT NULL DEFAULT '',
    "nameSearch" TEXT NOT NULL DEFAULT '',
    "phone" TEXT NOT NULL DEFAULT '',
    "email" TEXT NOT NULL DEFAULT '',
    "rfc" TEXT NOT NULL DEFAULT '',
    "legalName" TEXT NOT NULL DEFAULT '',
    "taxRegime" TEXT NOT NULL DEFAULT '',
    "taxZipCode" TEXT NOT NULL DEFAULT '',
    "notes" TEXT NOT NULL DEFAULT '',
    "creditLimitCents" INTEGER NOT NULL DEFAULT 0,
    "balanceCents" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3),

    CONSTRAINT "PosCustomer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosCustomerMovement" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "customer" TEXT,
    "type" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "resultingBalanceCents" INTEGER NOT NULL,
    "method" TEXT,
    "reference" TEXT NOT NULL DEFAULT '',
    "note" TEXT NOT NULL DEFAULT '',
    "clientUuid" TEXT,
    "sale" TEXT,
    "shift" TEXT,
    "branch" TEXT,
    "staff" TEXT,
    "authorizedBy" TEXT,
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PosCustomerMovement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosLoyaltyProgram" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "key" TEXT NOT NULL DEFAULT '',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "cardTitle" TEXT NOT NULL DEFAULT 'Tarjeta de cliente frecuente',
    "stampsRequired" INTEGER NOT NULL DEFAULT 10,
    "minPurchaseCents" INTEGER NOT NULL DEFAULT 0,
    "rewardType" TEXT NOT NULL DEFAULT 'product',
    "rewardVariant" TEXT,
    "rewardPercent" INTEGER DEFAULT 0,
    "rewardAmountCents" INTEGER DEFAULT 0,
    "rewardLabel" TEXT NOT NULL DEFAULT '',
    "brandColor" TEXT NOT NULL DEFAULT '#D7263D',
    "terms" TEXT NOT NULL DEFAULT '',
    "joinSlug" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3),

    CONSTRAINT "PosLoyaltyProgram_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosLoyaltyCard" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "customer" TEXT,
    "program" TEXT,
    "serial" TEXT NOT NULL DEFAULT '',
    "stamps" INTEGER NOT NULL DEFAULT 0,
    "rewardsAvailable" INTEGER NOT NULL DEFAULT 0,
    "lifetimeStamps" INTEGER NOT NULL DEFAULT 0,
    "rewardsRedeemed" INTEGER NOT NULL DEFAULT 0,
    "lastStampDay" TEXT,
    "lastStampSale" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3),

    CONSTRAINT "PosLoyaltyCard_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosLoyaltyEvent" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "card" TEXT,
    "type" TEXT NOT NULL,
    "stampsDelta" INTEGER NOT NULL DEFAULT 0,
    "rewardsDelta" INTEGER NOT NULL DEFAULT 0,
    "resultingStamps" INTEGER NOT NULL DEFAULT 0,
    "resultingRewards" INTEGER NOT NULL DEFAULT 0,
    "sale" TEXT,
    "branch" TEXT,
    "staff" TEXT,
    "note" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PosLoyaltyEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosAiScan" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "branch" TEXT,
    "staff" TEXT,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'review',
    "lines" JSONB,
    "lineCount" INTEGER DEFAULT 0,
    "supplier" TEXT NOT NULL DEFAULT '',
    "folio" TEXT NOT NULL DEFAULT '',
    "receiptDate" TEXT NOT NULL DEFAULT '',
    "receiptTotalCents" INTEGER,
    "aiNote" TEXT NOT NULL DEFAULT '',
    "creditsCharged" INTEGER DEFAULT 0,
    "appliedAt" TIMESTAMP(3),
    "appliedBy" TEXT,
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3),

    CONSTRAINT "PosAiScan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosBusinessSettings" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "key" TEXT NOT NULL DEFAULT '',
    "brandColor" TEXT,
    "legalName" TEXT NOT NULL DEFAULT '',
    "taxId" TEXT NOT NULL DEFAULT '',
    "ticketShowLogo" BOOLEAN NOT NULL DEFAULT true,
    "ticketShowLegal" BOOLEAN NOT NULL DEFAULT false,
    "ticketShowAddress" BOOLEAN NOT NULL DEFAULT true,
    "ticketShowPhone" BOOLEAN NOT NULL DEFAULT true,
    "ticketQrLoyalty" BOOLEAN NOT NULL DEFAULT true,
    "ticketQrUrl" TEXT NOT NULL DEFAULT '',
    "ticketQrLabel" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3),

    CONSTRAINT "PosBusinessSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosActivity" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "branch" TEXT,
    "register" TEXT,
    "staff" TEXT,
    "staffName" TEXT NOT NULL DEFAULT '',
    "user" TEXT,
    "device" TEXT,
    "action" TEXT NOT NULL DEFAULT '',
    "category" TEXT NOT NULL DEFAULT '',
    "summary" TEXT NOT NULL DEFAULT '',
    "entityType" TEXT NOT NULL DEFAULT '',
    "entityId" TEXT NOT NULL DEFAULT '',
    "amountCents" INTEGER,
    "metadata" JSONB,
    "ip" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PosActivity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosDevice" (
    "id" TEXT NOT NULL,
    "company" TEXT,
    "key" TEXT NOT NULL DEFAULT '',
    "name" TEXT NOT NULL DEFAULT '',
    "label" TEXT NOT NULL DEFAULT '',
    "userAgent" TEXT NOT NULL DEFAULT '',
    "lastIp" TEXT NOT NULL DEFAULT '',
    "lastUser" TEXT,
    "lastStaff" TEXT,
    "lastStaffName" TEXT NOT NULL DEFAULT '',
    "lastBranch" TEXT,
    "lastSeenAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "revokedByName" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PosDevice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "_PosStaff_branches" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "SaasCompanyApp_stripeSubscriptionId_key" ON "SaasCompanyApp"("stripeSubscriptionId");

-- CreateIndex
CREATE INDEX "SaasCompanyApp_company_idx" ON "SaasCompanyApp"("company");

-- CreateIndex
CREATE INDEX "SaasCompanyApp_plan_idx" ON "SaasCompanyApp"("plan");

-- CreateIndex
CREATE INDEX "SaasCompanyApp_billingUser_idx" ON "SaasCompanyApp"("billingUser");

-- CreateIndex
CREATE INDEX "SaasCompanyApp_paymentMethod_idx" ON "SaasCompanyApp"("paymentMethod");

-- CreateIndex
CREATE UNIQUE INDEX "SaasCompanyApp_company_app_key" ON "SaasCompanyApp"("company", "app");

-- CreateIndex
CREATE INDEX "PosBranch_company_idx" ON "PosBranch"("company");

-- CreateIndex
CREATE INDEX "PosRegister_company_idx" ON "PosRegister"("company");

-- CreateIndex
CREATE INDEX "PosRegister_branch_idx" ON "PosRegister"("branch");

-- CreateIndex
CREATE INDEX "PosRole_company_idx" ON "PosRole"("company");

-- CreateIndex
CREATE UNIQUE INDEX "PosRole_company_key_key" ON "PosRole"("company", "key");

-- CreateIndex
CREATE INDEX "PosStaff_company_idx" ON "PosStaff"("company");

-- CreateIndex
CREATE INDEX "PosStaff_role_idx" ON "PosStaff"("role");

-- CreateIndex
CREATE INDEX "PosStaff_user_idx" ON "PosStaff"("user");

-- CreateIndex
CREATE UNIQUE INDEX "PosStaff_company_pinLookup_key" ON "PosStaff"("company", "pinLookup");

-- CreateIndex
CREATE UNIQUE INDEX "PosStaff_company_user_key" ON "PosStaff"("company", "user");

-- CreateIndex
CREATE INDEX "PosCategory_company_idx" ON "PosCategory"("company");

-- CreateIndex
CREATE INDEX "PosBrand_company_idx" ON "PosBrand"("company");

-- CreateIndex
CREATE INDEX "PosProduct_company_idx" ON "PosProduct"("company");

-- CreateIndex
CREATE INDEX "PosProduct_category_idx" ON "PosProduct"("category");

-- CreateIndex
CREATE INDEX "PosProduct_brand_idx" ON "PosProduct"("brand");

-- CreateIndex
CREATE INDEX "PosProduct_company_nameSearch_idx" ON "PosProduct"("company", "nameSearch");

-- CreateIndex
CREATE INDEX "PosVariant_company_idx" ON "PosVariant"("company");

-- CreateIndex
CREATE INDEX "PosVariant_product_idx" ON "PosVariant"("product");

-- CreateIndex
CREATE UNIQUE INDEX "PosVariant_company_sku_key" ON "PosVariant"("company", "sku");

-- CreateIndex
CREATE INDEX "PosBarcode_company_idx" ON "PosBarcode"("company");

-- CreateIndex
CREATE INDEX "PosBarcode_variant_idx" ON "PosBarcode"("variant");

-- CreateIndex
CREATE UNIQUE INDEX "PosBarcode_company_code_key" ON "PosBarcode"("company", "code");

-- CreateIndex
CREATE INDEX "PosStock_company_idx" ON "PosStock"("company");

-- CreateIndex
CREATE INDEX "PosStock_variant_idx" ON "PosStock"("variant");

-- CreateIndex
CREATE INDEX "PosStock_branch_idx" ON "PosStock"("branch");

-- CreateIndex
CREATE INDEX "PosStock_branch_company_idx" ON "PosStock"("branch", "company");

-- CreateIndex
CREATE UNIQUE INDEX "PosStock_variant_branch_key" ON "PosStock"("variant", "branch");

-- CreateIndex
CREATE INDEX "PosStockMovement_company_idx" ON "PosStockMovement"("company");

-- CreateIndex
CREATE INDEX "PosStockMovement_variant_idx" ON "PosStockMovement"("variant");

-- CreateIndex
CREATE INDEX "PosStockMovement_branch_idx" ON "PosStockMovement"("branch");

-- CreateIndex
CREATE INDEX "PosStockMovement_staff_idx" ON "PosStockMovement"("staff");

-- CreateIndex
CREATE INDEX "PosStockMovement_authorizedBy_idx" ON "PosStockMovement"("authorizedBy");

-- CreateIndex
CREATE INDEX "PosStockMovement_sale_idx" ON "PosStockMovement"("sale");

-- CreateIndex
CREATE INDEX "PosStockMovement_variant_branch_createdAt_idx" ON "PosStockMovement"("variant", "branch", "createdAt");

-- CreateIndex
CREATE INDEX "PosStockMovement_company_createdAt_idx" ON "PosStockMovement"("company", "createdAt");

-- CreateIndex
CREATE INDEX "PosShift_company_idx" ON "PosShift"("company");

-- CreateIndex
CREATE INDEX "PosShift_branch_idx" ON "PosShift"("branch");

-- CreateIndex
CREATE INDEX "PosShift_register_idx" ON "PosShift"("register");

-- CreateIndex
CREATE INDEX "PosShift_staff_idx" ON "PosShift"("staff");

-- CreateIndex
CREATE INDEX "PosShift_closedBy_idx" ON "PosShift"("closedBy");

-- CreateIndex
CREATE INDEX "PosShift_register_status_idx" ON "PosShift"("register", "status");

-- CreateIndex
CREATE INDEX "PosShift_company_openedAt_idx" ON "PosShift"("company", "openedAt");

-- CreateIndex
CREATE UNIQUE INDEX "PosShift_openKey_key" ON "PosShift"("openKey");

-- CreateIndex
CREATE INDEX "PosCashMovement_company_idx" ON "PosCashMovement"("company");

-- CreateIndex
CREATE INDEX "PosCashMovement_shift_idx" ON "PosCashMovement"("shift");

-- CreateIndex
CREATE INDEX "PosCashMovement_staff_idx" ON "PosCashMovement"("staff");

-- CreateIndex
CREATE INDEX "PosCashMovement_authorizedBy_idx" ON "PosCashMovement"("authorizedBy");

-- CreateIndex
CREATE UNIQUE INDEX "PosSale_clientUuid_key" ON "PosSale"("clientUuid");

-- CreateIndex
CREATE INDEX "PosSale_company_idx" ON "PosSale"("company");

-- CreateIndex
CREATE INDEX "PosSale_branch_idx" ON "PosSale"("branch");

-- CreateIndex
CREATE INDEX "PosSale_register_idx" ON "PosSale"("register");

-- CreateIndex
CREATE INDEX "PosSale_shift_idx" ON "PosSale"("shift");

-- CreateIndex
CREATE INDEX "PosSale_staff_idx" ON "PosSale"("staff");

-- CreateIndex
CREATE INDEX "PosSale_authorizedBy_idx" ON "PosSale"("authorizedBy");

-- CreateIndex
CREATE INDEX "PosSale_customer_idx" ON "PosSale"("customer");

-- CreateIndex
CREATE INDEX "PosSale_cancelledBy_idx" ON "PosSale"("cancelledBy");

-- CreateIndex
CREATE INDEX "PosSale_branch_createdAt_idx" ON "PosSale"("branch", "createdAt");

-- CreateIndex
CREATE INDEX "PosSale_company_createdAt_idx" ON "PosSale"("company", "createdAt");

-- CreateIndex
CREATE INDEX "PosSale_customer_createdAt_idx" ON "PosSale"("customer", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PosSale_branch_folio_key" ON "PosSale"("branch", "folio");

-- CreateIndex
CREATE INDEX "PosSaleItem_company_idx" ON "PosSaleItem"("company");

-- CreateIndex
CREATE INDEX "PosSaleItem_sale_idx" ON "PosSaleItem"("sale");

-- CreateIndex
CREATE INDEX "PosSaleItem_variant_idx" ON "PosSaleItem"("variant");

-- CreateIndex
CREATE INDEX "PosPayment_company_idx" ON "PosPayment"("company");

-- CreateIndex
CREATE INDEX "PosPayment_sale_idx" ON "PosPayment"("sale");

-- CreateIndex
CREATE INDEX "PosPayment_shift_idx" ON "PosPayment"("shift");

-- CreateIndex
CREATE INDEX "PosPayment_shift_method_idx" ON "PosPayment"("shift", "method");

-- CreateIndex
CREATE INDEX "PosCustomer_company_idx" ON "PosCustomer"("company");

-- CreateIndex
CREATE INDEX "PosCustomer_company_nameSearch_idx" ON "PosCustomer"("company", "nameSearch");

-- CreateIndex
CREATE INDEX "PosCustomer_company_phone_idx" ON "PosCustomer"("company", "phone");

-- CreateIndex
CREATE INDEX "PosCustomer_company_balanceCents_idx" ON "PosCustomer"("company", "balanceCents");

-- CreateIndex
CREATE UNIQUE INDEX "PosCustomerMovement_clientUuid_key" ON "PosCustomerMovement"("clientUuid");

-- CreateIndex
CREATE INDEX "PosCustomerMovement_company_idx" ON "PosCustomerMovement"("company");

-- CreateIndex
CREATE INDEX "PosCustomerMovement_customer_idx" ON "PosCustomerMovement"("customer");

-- CreateIndex
CREATE INDEX "PosCustomerMovement_sale_idx" ON "PosCustomerMovement"("sale");

-- CreateIndex
CREATE INDEX "PosCustomerMovement_shift_idx" ON "PosCustomerMovement"("shift");

-- CreateIndex
CREATE INDEX "PosCustomerMovement_branch_idx" ON "PosCustomerMovement"("branch");

-- CreateIndex
CREATE INDEX "PosCustomerMovement_staff_idx" ON "PosCustomerMovement"("staff");

-- CreateIndex
CREATE INDEX "PosCustomerMovement_authorizedBy_idx" ON "PosCustomerMovement"("authorizedBy");

-- CreateIndex
CREATE INDEX "PosCustomerMovement_customer_createdAt_idx" ON "PosCustomerMovement"("customer", "createdAt");

-- CreateIndex
CREATE INDEX "PosCustomerMovement_shift_type_idx" ON "PosCustomerMovement"("shift", "type");

-- CreateIndex
CREATE UNIQUE INDEX "PosLoyaltyProgram_key_key" ON "PosLoyaltyProgram"("key");

-- CreateIndex
CREATE UNIQUE INDEX "PosLoyaltyProgram_joinSlug_key" ON "PosLoyaltyProgram"("joinSlug");

-- CreateIndex
CREATE INDEX "PosLoyaltyProgram_company_idx" ON "PosLoyaltyProgram"("company");

-- CreateIndex
CREATE INDEX "PosLoyaltyProgram_rewardVariant_idx" ON "PosLoyaltyProgram"("rewardVariant");

-- CreateIndex
CREATE UNIQUE INDEX "PosLoyaltyCard_customer_key" ON "PosLoyaltyCard"("customer");

-- CreateIndex
CREATE UNIQUE INDEX "PosLoyaltyCard_serial_key" ON "PosLoyaltyCard"("serial");

-- CreateIndex
CREATE INDEX "PosLoyaltyCard_company_idx" ON "PosLoyaltyCard"("company");

-- CreateIndex
CREATE INDEX "PosLoyaltyCard_program_idx" ON "PosLoyaltyCard"("program");

-- CreateIndex
CREATE INDEX "PosLoyaltyCard_company_updatedAt_idx" ON "PosLoyaltyCard"("company", "updatedAt");

-- CreateIndex
CREATE INDEX "PosLoyaltyEvent_company_idx" ON "PosLoyaltyEvent"("company");

-- CreateIndex
CREATE INDEX "PosLoyaltyEvent_card_idx" ON "PosLoyaltyEvent"("card");

-- CreateIndex
CREATE INDEX "PosLoyaltyEvent_sale_idx" ON "PosLoyaltyEvent"("sale");

-- CreateIndex
CREATE INDEX "PosLoyaltyEvent_branch_idx" ON "PosLoyaltyEvent"("branch");

-- CreateIndex
CREATE INDEX "PosLoyaltyEvent_staff_idx" ON "PosLoyaltyEvent"("staff");

-- CreateIndex
CREATE INDEX "PosLoyaltyEvent_card_createdAt_idx" ON "PosLoyaltyEvent"("card", "createdAt");

-- CreateIndex
CREATE INDEX "PosAiScan_company_idx" ON "PosAiScan"("company");

-- CreateIndex
CREATE INDEX "PosAiScan_branch_idx" ON "PosAiScan"("branch");

-- CreateIndex
CREATE INDEX "PosAiScan_staff_idx" ON "PosAiScan"("staff");

-- CreateIndex
CREATE INDEX "PosAiScan_appliedBy_idx" ON "PosAiScan"("appliedBy");

-- CreateIndex
CREATE INDEX "PosAiScan_company_createdAt_idx" ON "PosAiScan"("company", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PosBusinessSettings_key_key" ON "PosBusinessSettings"("key");

-- CreateIndex
CREATE INDEX "PosBusinessSettings_company_idx" ON "PosBusinessSettings"("company");

-- CreateIndex
CREATE INDEX "PosActivity_company_idx" ON "PosActivity"("company");

-- CreateIndex
CREATE INDEX "PosActivity_branch_idx" ON "PosActivity"("branch");

-- CreateIndex
CREATE INDEX "PosActivity_register_idx" ON "PosActivity"("register");

-- CreateIndex
CREATE INDEX "PosActivity_staff_idx" ON "PosActivity"("staff");

-- CreateIndex
CREATE INDEX "PosActivity_user_idx" ON "PosActivity"("user");

-- CreateIndex
CREATE INDEX "PosActivity_device_idx" ON "PosActivity"("device");

-- CreateIndex
CREATE INDEX "PosActivity_company_createdAt_idx" ON "PosActivity"("company", "createdAt");

-- CreateIndex
CREATE INDEX "PosActivity_company_staff_createdAt_idx" ON "PosActivity"("company", "staff", "createdAt");

-- CreateIndex
CREATE INDEX "PosActivity_company_category_createdAt_idx" ON "PosActivity"("company", "category", "createdAt");

-- CreateIndex
CREATE INDEX "PosActivity_device_createdAt_idx" ON "PosActivity"("device", "createdAt");

-- CreateIndex
CREATE INDEX "PosDevice_company_idx" ON "PosDevice"("company");

-- CreateIndex
CREATE INDEX "PosDevice_lastUser_idx" ON "PosDevice"("lastUser");

-- CreateIndex
CREATE INDEX "PosDevice_lastStaff_idx" ON "PosDevice"("lastStaff");

-- CreateIndex
CREATE INDEX "PosDevice_lastBranch_idx" ON "PosDevice"("lastBranch");

-- CreateIndex
CREATE INDEX "PosDevice_company_lastSeenAt_idx" ON "PosDevice"("company", "lastSeenAt");

-- CreateIndex
CREATE UNIQUE INDEX "PosDevice_company_key_key" ON "PosDevice"("company", "key");

-- CreateIndex
CREATE UNIQUE INDEX "_PosStaff_branches_AB_unique" ON "_PosStaff_branches"("A", "B");

-- CreateIndex
CREATE INDEX "_PosStaff_branches_B_index" ON "_PosStaff_branches"("B");

-- CreateIndex
CREATE INDEX "SaasCredit_app_idx" ON "SaasCredit"("app");

-- CreateIndex
CREATE INDEX "SaasPlan_app_idx" ON "SaasPlan"("app");

-- AddForeignKey
ALTER TABLE "SaasCompanyApp" ADD CONSTRAINT "SaasCompanyApp_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SaasCompanyApp" ADD CONSTRAINT "SaasCompanyApp_plan_fkey" FOREIGN KEY ("plan") REFERENCES "SaasPlan"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SaasCompanyApp" ADD CONSTRAINT "SaasCompanyApp_billingUser_fkey" FOREIGN KEY ("billingUser") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SaasCompanyApp" ADD CONSTRAINT "SaasCompanyApp_paymentMethod_fkey" FOREIGN KEY ("paymentMethod") REFERENCES "SaasPaymentMethod"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosBranch" ADD CONSTRAINT "PosBranch_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosRegister" ADD CONSTRAINT "PosRegister_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosRegister" ADD CONSTRAINT "PosRegister_branch_fkey" FOREIGN KEY ("branch") REFERENCES "PosBranch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosRole" ADD CONSTRAINT "PosRole_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosStaff" ADD CONSTRAINT "PosStaff_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosStaff" ADD CONSTRAINT "PosStaff_role_fkey" FOREIGN KEY ("role") REFERENCES "PosRole"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosStaff" ADD CONSTRAINT "PosStaff_user_fkey" FOREIGN KEY ("user") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosCategory" ADD CONSTRAINT "PosCategory_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosBrand" ADD CONSTRAINT "PosBrand_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosProduct" ADD CONSTRAINT "PosProduct_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosProduct" ADD CONSTRAINT "PosProduct_category_fkey" FOREIGN KEY ("category") REFERENCES "PosCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosProduct" ADD CONSTRAINT "PosProduct_brand_fkey" FOREIGN KEY ("brand") REFERENCES "PosBrand"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosVariant" ADD CONSTRAINT "PosVariant_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosVariant" ADD CONSTRAINT "PosVariant_product_fkey" FOREIGN KEY ("product") REFERENCES "PosProduct"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosBarcode" ADD CONSTRAINT "PosBarcode_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosBarcode" ADD CONSTRAINT "PosBarcode_variant_fkey" FOREIGN KEY ("variant") REFERENCES "PosVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosStock" ADD CONSTRAINT "PosStock_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosStock" ADD CONSTRAINT "PosStock_variant_fkey" FOREIGN KEY ("variant") REFERENCES "PosVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosStock" ADD CONSTRAINT "PosStock_branch_fkey" FOREIGN KEY ("branch") REFERENCES "PosBranch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosStockMovement" ADD CONSTRAINT "PosStockMovement_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosStockMovement" ADD CONSTRAINT "PosStockMovement_variant_fkey" FOREIGN KEY ("variant") REFERENCES "PosVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosStockMovement" ADD CONSTRAINT "PosStockMovement_branch_fkey" FOREIGN KEY ("branch") REFERENCES "PosBranch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosStockMovement" ADD CONSTRAINT "PosStockMovement_staff_fkey" FOREIGN KEY ("staff") REFERENCES "PosStaff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosStockMovement" ADD CONSTRAINT "PosStockMovement_authorizedBy_fkey" FOREIGN KEY ("authorizedBy") REFERENCES "PosStaff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosStockMovement" ADD CONSTRAINT "PosStockMovement_sale_fkey" FOREIGN KEY ("sale") REFERENCES "PosSale"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosShift" ADD CONSTRAINT "PosShift_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosShift" ADD CONSTRAINT "PosShift_branch_fkey" FOREIGN KEY ("branch") REFERENCES "PosBranch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosShift" ADD CONSTRAINT "PosShift_register_fkey" FOREIGN KEY ("register") REFERENCES "PosRegister"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosShift" ADD CONSTRAINT "PosShift_staff_fkey" FOREIGN KEY ("staff") REFERENCES "PosStaff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosShift" ADD CONSTRAINT "PosShift_closedBy_fkey" FOREIGN KEY ("closedBy") REFERENCES "PosStaff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosCashMovement" ADD CONSTRAINT "PosCashMovement_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosCashMovement" ADD CONSTRAINT "PosCashMovement_shift_fkey" FOREIGN KEY ("shift") REFERENCES "PosShift"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosCashMovement" ADD CONSTRAINT "PosCashMovement_staff_fkey" FOREIGN KEY ("staff") REFERENCES "PosStaff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosCashMovement" ADD CONSTRAINT "PosCashMovement_authorizedBy_fkey" FOREIGN KEY ("authorizedBy") REFERENCES "PosStaff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosSale" ADD CONSTRAINT "PosSale_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosSale" ADD CONSTRAINT "PosSale_branch_fkey" FOREIGN KEY ("branch") REFERENCES "PosBranch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosSale" ADD CONSTRAINT "PosSale_register_fkey" FOREIGN KEY ("register") REFERENCES "PosRegister"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosSale" ADD CONSTRAINT "PosSale_shift_fkey" FOREIGN KEY ("shift") REFERENCES "PosShift"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosSale" ADD CONSTRAINT "PosSale_staff_fkey" FOREIGN KEY ("staff") REFERENCES "PosStaff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosSale" ADD CONSTRAINT "PosSale_authorizedBy_fkey" FOREIGN KEY ("authorizedBy") REFERENCES "PosStaff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosSale" ADD CONSTRAINT "PosSale_customer_fkey" FOREIGN KEY ("customer") REFERENCES "PosCustomer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosSale" ADD CONSTRAINT "PosSale_cancelledBy_fkey" FOREIGN KEY ("cancelledBy") REFERENCES "PosStaff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosSaleItem" ADD CONSTRAINT "PosSaleItem_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosSaleItem" ADD CONSTRAINT "PosSaleItem_sale_fkey" FOREIGN KEY ("sale") REFERENCES "PosSale"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosSaleItem" ADD CONSTRAINT "PosSaleItem_variant_fkey" FOREIGN KEY ("variant") REFERENCES "PosVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosPayment" ADD CONSTRAINT "PosPayment_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosPayment" ADD CONSTRAINT "PosPayment_sale_fkey" FOREIGN KEY ("sale") REFERENCES "PosSale"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosPayment" ADD CONSTRAINT "PosPayment_shift_fkey" FOREIGN KEY ("shift") REFERENCES "PosShift"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosCustomer" ADD CONSTRAINT "PosCustomer_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosCustomerMovement" ADD CONSTRAINT "PosCustomerMovement_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosCustomerMovement" ADD CONSTRAINT "PosCustomerMovement_customer_fkey" FOREIGN KEY ("customer") REFERENCES "PosCustomer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosCustomerMovement" ADD CONSTRAINT "PosCustomerMovement_sale_fkey" FOREIGN KEY ("sale") REFERENCES "PosSale"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosCustomerMovement" ADD CONSTRAINT "PosCustomerMovement_shift_fkey" FOREIGN KEY ("shift") REFERENCES "PosShift"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosCustomerMovement" ADD CONSTRAINT "PosCustomerMovement_branch_fkey" FOREIGN KEY ("branch") REFERENCES "PosBranch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosCustomerMovement" ADD CONSTRAINT "PosCustomerMovement_staff_fkey" FOREIGN KEY ("staff") REFERENCES "PosStaff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosCustomerMovement" ADD CONSTRAINT "PosCustomerMovement_authorizedBy_fkey" FOREIGN KEY ("authorizedBy") REFERENCES "PosStaff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosLoyaltyProgram" ADD CONSTRAINT "PosLoyaltyProgram_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosLoyaltyProgram" ADD CONSTRAINT "PosLoyaltyProgram_rewardVariant_fkey" FOREIGN KEY ("rewardVariant") REFERENCES "PosVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosLoyaltyCard" ADD CONSTRAINT "PosLoyaltyCard_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosLoyaltyCard" ADD CONSTRAINT "PosLoyaltyCard_customer_fkey" FOREIGN KEY ("customer") REFERENCES "PosCustomer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosLoyaltyCard" ADD CONSTRAINT "PosLoyaltyCard_program_fkey" FOREIGN KEY ("program") REFERENCES "PosLoyaltyProgram"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosLoyaltyEvent" ADD CONSTRAINT "PosLoyaltyEvent_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosLoyaltyEvent" ADD CONSTRAINT "PosLoyaltyEvent_card_fkey" FOREIGN KEY ("card") REFERENCES "PosLoyaltyCard"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosLoyaltyEvent" ADD CONSTRAINT "PosLoyaltyEvent_sale_fkey" FOREIGN KEY ("sale") REFERENCES "PosSale"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosLoyaltyEvent" ADD CONSTRAINT "PosLoyaltyEvent_branch_fkey" FOREIGN KEY ("branch") REFERENCES "PosBranch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosLoyaltyEvent" ADD CONSTRAINT "PosLoyaltyEvent_staff_fkey" FOREIGN KEY ("staff") REFERENCES "PosStaff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosAiScan" ADD CONSTRAINT "PosAiScan_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosAiScan" ADD CONSTRAINT "PosAiScan_branch_fkey" FOREIGN KEY ("branch") REFERENCES "PosBranch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosAiScan" ADD CONSTRAINT "PosAiScan_staff_fkey" FOREIGN KEY ("staff") REFERENCES "PosStaff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosAiScan" ADD CONSTRAINT "PosAiScan_appliedBy_fkey" FOREIGN KEY ("appliedBy") REFERENCES "PosStaff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosBusinessSettings" ADD CONSTRAINT "PosBusinessSettings_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosActivity" ADD CONSTRAINT "PosActivity_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosActivity" ADD CONSTRAINT "PosActivity_branch_fkey" FOREIGN KEY ("branch") REFERENCES "PosBranch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosActivity" ADD CONSTRAINT "PosActivity_register_fkey" FOREIGN KEY ("register") REFERENCES "PosRegister"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosActivity" ADD CONSTRAINT "PosActivity_staff_fkey" FOREIGN KEY ("staff") REFERENCES "PosStaff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosActivity" ADD CONSTRAINT "PosActivity_user_fkey" FOREIGN KEY ("user") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosActivity" ADD CONSTRAINT "PosActivity_device_fkey" FOREIGN KEY ("device") REFERENCES "PosDevice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosDevice" ADD CONSTRAINT "PosDevice_company_fkey" FOREIGN KEY ("company") REFERENCES "SaasCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosDevice" ADD CONSTRAINT "PosDevice_lastUser_fkey" FOREIGN KEY ("lastUser") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosDevice" ADD CONSTRAINT "PosDevice_lastStaff_fkey" FOREIGN KEY ("lastStaff") REFERENCES "PosStaff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosDevice" ADD CONSTRAINT "PosDevice_lastBranch_fkey" FOREIGN KEY ("lastBranch") REFERENCES "PosBranch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_PosStaff_branches" ADD CONSTRAINT "_PosStaff_branches_A_fkey" FOREIGN KEY ("A") REFERENCES "PosBranch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_PosStaff_branches" ADD CONSTRAINT "_PosStaff_branches_B_fkey" FOREIGN KEY ("B") REFERENCES "PosStaff"("id") ON DELETE CASCADE ON UPDATE CASCADE;
