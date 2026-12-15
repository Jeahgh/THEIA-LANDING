ALTER TYPE "BillingInvoiceStatus" ADD VALUE 'WAIVED';

CREATE TYPE "BillingAdjustmentKind" AS ENUM ('TRANSFER', 'OTHER_PAYMENT', 'WAIVER');

ALTER TABLE "BillingInvoice"
    ADD COLUMN "adminAdjustmentKind" "BillingAdjustmentKind",
    ADD COLUMN "adminAdjustmentNote" TEXT,
    ADD COLUMN "adminPaymentDate" DATE,
    ADD COLUMN "adminAdjustedAt" TIMESTAMP(3),
    ADD COLUMN "adminAdjustedById" TEXT;

CREATE INDEX "BillingInvoice_environment_adminAdjustedAt_idx" ON "BillingInvoice"("environment", "adminAdjustedAt");

ALTER TABLE "BillingInvoice" ADD CONSTRAINT "BillingInvoice_adminAdjustedById_fkey" FOREIGN KEY ("adminAdjustedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
