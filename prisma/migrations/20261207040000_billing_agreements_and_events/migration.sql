ALTER TABLE "BillingCheckout" ADD COLUMN "reviewedAt" TIMESTAMP(3);
ALTER TABLE "BillingInvoice" ADD COLUMN "reviewedAt" TIMESTAMP(3);

CREATE TYPE "BillingAgreementKind" AS ENUM ('SPECIAL_RATE', 'SCHOLARSHIP', 'PAUSE', 'EXTENSION', 'INSTALLMENT');

CREATE TABLE "BillingAgreement" (
  "id" TEXT PRIMARY KEY,
  "environment" TEXT NOT NULL CHECK ("environment" IN ('sandbox', 'production')),
  "userId" TEXT NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "actorId" TEXT NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "kind" "BillingAgreementKind" NOT NULL,
  "effectiveFrom" DATE NOT NULL,
  "effectiveUntil" DATE,
  "amount" INTEGER CHECK ("amount" IS NULL OR "amount" >= 0),
  "note" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ("effectiveUntil" IS NULL OR "effectiveUntil" >= "effectiveFrom")
);
CREATE INDEX "BillingAgreement_environment_userId_effectiveFrom_idx" ON "BillingAgreement"("environment", "userId", "effectiveFrom");

CREATE TABLE "BillingEvent" (
  "id" TEXT PRIMARY KEY,
  "environment" TEXT NOT NULL CHECK ("environment" IN ('sandbox', 'production')),
  "userId" TEXT NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "actorId" TEXT REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "kind" TEXT NOT NULL,
  "reference" TEXT NOT NULL,
  "detail" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "BillingEvent_environment_userId_createdAt_idx" ON "BillingEvent"("environment", "userId", "createdAt");
