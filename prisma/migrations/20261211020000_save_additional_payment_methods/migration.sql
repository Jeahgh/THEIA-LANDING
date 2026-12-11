CREATE TABLE "BillingPaymentMethod" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "environment" TEXT NOT NULL,
  "flowCustomerId" TEXT,
  "registerToken" TEXT,
  "cardBrand" TEXT,
  "cardLast4" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BillingPaymentMethod_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "BillingPaymentMethod_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "BillingPaymentMethod_flowCustomerId_key" ON "BillingPaymentMethod"("flowCustomerId");
CREATE UNIQUE INDEX "BillingPaymentMethod_registerToken_key" ON "BillingPaymentMethod"("registerToken");
CREATE INDEX "BillingPaymentMethod_userId_environment_createdAt_idx" ON "BillingPaymentMethod"("userId", "environment", "createdAt");
