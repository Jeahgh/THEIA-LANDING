CREATE TYPE "BillingCheckoutStatus" AS ENUM ('OPEN', 'REJECTED', 'EXPIRED', 'PAID', 'REVIEW');

ALTER TABLE "Plan" ADD COLUMN "annualPrice" INTEGER,
ADD CONSTRAINT "Plan_annual_price_valid" CHECK ("annualPrice" IS NULL OR "annualPrice" >= 350);
ALTER TABLE "BillingSubscription" ADD COLUMN "providerStartDate" DATE;
ALTER TABLE "BillingInvoice" ALTER COLUMN "flowInvoiceId" DROP NOT NULL,
ADD COLUMN "isObligation" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "reviewReason" TEXT;

UPDATE "BillingInvoice" AS i SET "isObligation" = false
FROM "BillingSubscription" AS s
WHERE s.id = i."subscriptionId" AND s."paidUntil" IS NULL AND i.status IN ('PENDING', 'CANCELED');

CREATE INDEX "BillingInvoice_environment_paidAt_idx" ON "BillingInvoice"("environment", "paidAt");

CREATE TABLE "BillingCheckout" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "environment" TEXT NOT NULL CHECK ("environment" IN ('sandbox', 'production')),
  "planId" TEXT REFERENCES "Plan"(id) ON DELETE SET NULL ON UPDATE CASCADE,
  "planName" TEXT NOT NULL,
  "billingCycle" "BillingCycle" NOT NULL,
  "amount" INTEGER NOT NULL CHECK ("amount" >= 350),
  "status" "BillingCheckoutStatus" NOT NULL DEFAULT 'OPEN',
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "termsAcceptedAt" TIMESTAMP(3) NOT NULL,
  "flowOrder" TEXT,
  "checkoutUrl" TEXT,
  "subscriptionId" TEXT REFERENCES "BillingSubscription"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "paidAt" TIMESTAMP(3),
  "receivedAmount" INTEGER,
  "paymentMethod" TEXT,
  "fee" DECIMAL(14,2),
  "net" DECIMAL(14,2),
  "reviewReason" TEXT,
  "checkedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "BillingCheckout_subscriptionId_key" ON "BillingCheckout"("subscriptionId");
CREATE UNIQUE INDEX "BillingCheckout_environment_flowOrder_key" ON "BillingCheckout"("environment", "flowOrder");
CREATE UNIQUE INDEX "BillingCheckout_one_open_per_user" ON "BillingCheckout"("userId", "environment") WHERE "status" = 'OPEN';
CREATE INDEX "BillingCheckout_userId_environment_status_idx" ON "BillingCheckout"("userId", "environment", "status");
CREATE INDEX "BillingCheckout_environment_status_checkedAt_idx" ON "BillingCheckout"("environment", "status", "checkedAt");
CREATE INDEX "BillingCheckout_environment_paidAt_idx" ON "BillingCheckout"("environment", "paidAt");
