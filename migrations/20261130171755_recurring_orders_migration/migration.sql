-- AlterTable
ALTER TABLE "StoreOrder" ADD COLUMN     "subscription" TEXT,
ADD COLUMN     "subscriptionDiscountCents" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "StoreSettings" ADD COLUMN     "subscriptionDiscountPercent" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "subscriptionFreeShipping" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "subscriptionMaxAutoIncreasePercent" INTEGER NOT NULL DEFAULT 10,
ADD COLUMN     "subscriptionReminderDays" INTEGER NOT NULL DEFAULT 3;

-- CreateTable
CREATE TABLE "StoreSubscription" (
    "id" TEXT NOT NULL,
    "user" TEXT,
    "pet" TEXT,
    "name" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'active',
    "frequencyUnit" TEXT NOT NULL DEFAULT 'month',
    "frequencyInterval" INTEGER NOT NULL DEFAULT 1,
    "anchorDay" INTEGER DEFAULT 1,
    "nextRunDate" DATE,
    "reminderSentFor" DATE,
    "stripePaymentMethodId" TEXT NOT NULL DEFAULT '',
    "cardBrand" TEXT NOT NULL DEFAULT '',
    "cardLast4" TEXT NOT NULL DEFAULT '',
    "cardExpMonth" INTEGER,
    "cardExpYear" INTEGER,
    "currentOrder" TEXT,
    "failedAttempts" INTEGER NOT NULL DEFAULT 0,
    "nextRetryAt" TIMESTAMP(3),
    "lastFailureReason" TEXT NOT NULL DEFAULT '',
    "pausedReason" TEXT NOT NULL DEFAULT '',
    "cancelledAt" TIMESTAMP(3),
    "shipRecipientName" TEXT NOT NULL DEFAULT '',
    "shipPhone" TEXT NOT NULL DEFAULT '',
    "shipStreet" TEXT NOT NULL DEFAULT '',
    "shipExteriorNumber" TEXT NOT NULL DEFAULT '',
    "shipInteriorNumber" TEXT NOT NULL DEFAULT '',
    "shipNeighborhood" TEXT NOT NULL DEFAULT '',
    "shipCity" TEXT NOT NULL DEFAULT '',
    "shipStateCode" TEXT NOT NULL DEFAULT '',
    "shipPostalCode" TEXT NOT NULL DEFAULT '',
    "shipReferences" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StoreSubscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StoreSubscriptionItem" (
    "id" TEXT NOT NULL,
    "subscription" TEXT,
    "variant" TEXT,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "acceptedUnitPriceCents" INTEGER NOT NULL DEFAULT 0,
    "priceStatus" TEXT NOT NULL DEFAULT 'ok',
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StoreSubscriptionItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StoreSubscription_user_idx" ON "StoreSubscription"("user");

-- CreateIndex
CREATE INDEX "StoreSubscription_pet_idx" ON "StoreSubscription"("pet");

-- CreateIndex
CREATE INDEX "StoreSubscription_currentOrder_idx" ON "StoreSubscription"("currentOrder");

-- CreateIndex
CREATE INDEX "StoreSubscription_status_nextRunDate_idx" ON "StoreSubscription"("status", "nextRunDate");

-- CreateIndex
CREATE INDEX "StoreSubscription_status_nextRetryAt_idx" ON "StoreSubscription"("status", "nextRetryAt");

-- CreateIndex
CREATE INDEX "StoreSubscriptionItem_subscription_idx" ON "StoreSubscriptionItem"("subscription");

-- CreateIndex
CREATE INDEX "StoreSubscriptionItem_variant_idx" ON "StoreSubscriptionItem"("variant");

-- CreateIndex
CREATE INDEX "StoreOrder_subscription_idx" ON "StoreOrder"("subscription");

-- AddForeignKey
ALTER TABLE "StoreOrder" ADD CONSTRAINT "StoreOrder_subscription_fkey" FOREIGN KEY ("subscription") REFERENCES "StoreSubscription"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoreSubscription" ADD CONSTRAINT "StoreSubscription_user_fkey" FOREIGN KEY ("user") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoreSubscription" ADD CONSTRAINT "StoreSubscription_pet_fkey" FOREIGN KEY ("pet") REFERENCES "Pet"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoreSubscription" ADD CONSTRAINT "StoreSubscription_currentOrder_fkey" FOREIGN KEY ("currentOrder") REFERENCES "StoreOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoreSubscriptionItem" ADD CONSTRAINT "StoreSubscriptionItem_subscription_fkey" FOREIGN KEY ("subscription") REFERENCES "StoreSubscription"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoreSubscriptionItem" ADD CONSTRAINT "StoreSubscriptionItem_variant_fkey" FOREIGN KEY ("variant") REFERENCES "StoreProductVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;
