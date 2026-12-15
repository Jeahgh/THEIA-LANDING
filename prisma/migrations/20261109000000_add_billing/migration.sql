-- CreateEnum
CREATE TYPE "BillingInvoiceStatus" AS ENUM ('PENDING', 'PAID', 'CANCELED');

-- CreateTable
CREATE TABLE "BillingSubscription" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "environment" TEXT NOT NULL DEFAULT 'sandbox',
    "planId" TEXT,
    "planName" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'CLP',
    "flowPlanId" TEXT,
    "flowCustomerId" TEXT,
    "flowSubscriptionId" TEXT,
    "registerToken" TEXT,
    "autoRenew" BOOLEAN NOT NULL DEFAULT false,
    "authorizedAt" TIMESTAMP(3),
    "cardBrand" TEXT,
    "cardLast4" TEXT,
    "periodStart" DATE,
    "periodEnd" DATE,
    "paidUntil" DATE,
    "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
    "closedAt" TIMESTAMP(3),
    "lockToken" TEXT,
    "lockedUntil" TIMESTAMP(3),
    "lastSyncedAt" TIMESTAMP(3),
    "nextPlanId" TEXT,
    "nextPlanName" TEXT,
    "nextAmount" INTEGER,
    "nextFlowPlanId" TEXT,
    "nextChangeDate" DATE,
    "nextBalance" DECIMAL(14,2),
    "nextConfirmedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BillingSubscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BillingInvoice" (
    "id" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "flowInvoiceId" INTEGER NOT NULL,
    "flowOrder" TEXT,
    "planName" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'CLP',
    "status" "BillingInvoiceStatus" NOT NULL DEFAULT 'PENDING',
    "periodStart" DATE NOT NULL,
    "periodEnd" DATE NOT NULL,
    "dueDate" DATE NOT NULL,
    "paidAt" TIMESTAMP(3),
    "paymentMethod" TEXT,
    "fee" DECIMAL(14,2),
    "net" DECIMAL(14,2),
    "checkoutUrl" TEXT,
    "notificationClaimedAt" TIMESTAMP(3),
    "notificationSentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BillingInvoice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BillingSubscription_flowPlanId_key" ON "BillingSubscription"("flowPlanId");

-- CreateIndex
CREATE UNIQUE INDEX "BillingSubscription_flowCustomerId_key" ON "BillingSubscription"("flowCustomerId");

-- CreateIndex
CREATE UNIQUE INDEX "BillingSubscription_flowSubscriptionId_key" ON "BillingSubscription"("flowSubscriptionId");

-- CreateIndex
CREATE UNIQUE INDEX "BillingSubscription_registerToken_key" ON "BillingSubscription"("registerToken");

-- CreateIndex
CREATE INDEX "BillingSubscription_userId_environment_createdAt_idx" ON "BillingSubscription"("userId", "environment", "createdAt");

-- CreateIndex
CREATE INDEX "BillingInvoice_subscriptionId_periodStart_idx" ON "BillingInvoice"("subscriptionId", "periodStart");

-- CreateIndex
CREATE INDEX "BillingInvoice_environment_periodStart_status_idx" ON "BillingInvoice"("environment", "periodStart", "status");

-- CreateIndex
CREATE UNIQUE INDEX "BillingInvoice_environment_flowInvoiceId_key" ON "BillingInvoice"("environment", "flowInvoiceId");

-- CreateIndex
CREATE UNIQUE INDEX "BillingInvoice_environment_flowOrder_key" ON "BillingInvoice"("environment", "flowOrder");

-- AddForeignKey
ALTER TABLE "BillingSubscription" ADD CONSTRAINT "BillingSubscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BillingSubscription" ADD CONSTRAINT "BillingSubscription_planId_fkey" FOREIGN KEY ("planId") REFERENCES "Plan"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BillingInvoice" ADD CONSTRAINT "BillingInvoice_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "BillingSubscription"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Un solo contrato abierto por cuenta y entorno, también con peticiones concurrentes.
CREATE UNIQUE INDEX "BillingSubscription_one_open_per_user"
ON "BillingSubscription" ("userId", "environment") WHERE "closedAt" IS NULL;

ALTER TABLE "BillingSubscription"
ADD CONSTRAINT "BillingSubscription_valid_amount" CHECK ("amount" > 0 AND "currency" = 'CLP'),
ADD CONSTRAINT "BillingSubscription_valid_environment" CHECK ("environment" IN ('sandbox', 'production'));

ALTER TABLE "BillingInvoice"
ADD CONSTRAINT "BillingInvoice_valid_amount" CHECK ("amount" > 0 AND "currency" = 'CLP'),
ADD CONSTRAINT "BillingInvoice_valid_environment" CHECK ("environment" IN ('sandbox', 'production')),
ADD CONSTRAINT "BillingInvoice_valid_period" CHECK ("periodEnd" >= "periodStart");
