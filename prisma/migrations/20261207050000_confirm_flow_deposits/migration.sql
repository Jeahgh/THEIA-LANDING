CREATE TABLE "BillingFlowDeposit" (
  "id" TEXT PRIMARY KEY,
  "environment" TEXT NOT NULL CHECK ("environment" IN ('sandbox', 'production')),
  "settlementId" TEXT NOT NULL,
  "expectedAmount" INTEGER NOT NULL CHECK ("expectedAmount" >= 0),
  "depositedAmount" INTEGER NOT NULL CHECK ("depositedAmount" > 0),
  "depositedOn" DATE NOT NULL,
  "bankReference" TEXT NOT NULL,
  "actorId" TEXT NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "BillingFlowDeposit_environment_settlementId_key" ON "BillingFlowDeposit"("environment", "settlementId");
CREATE INDEX "BillingFlowDeposit_environment_depositedOn_idx" ON "BillingFlowDeposit"("environment", "depositedOn");
