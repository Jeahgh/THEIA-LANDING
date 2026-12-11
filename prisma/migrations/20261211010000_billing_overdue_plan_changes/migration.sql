ALTER TABLE "BillingSubscription" ADD COLUMN "providerEndedAt" TIMESTAMP(3);
ALTER TABLE "BillingCheckout" ADD COLUMN "replacesSubscriptionId" TEXT;

ALTER TABLE "BillingCheckout" ADD CONSTRAINT "BillingCheckout_replacesSubscriptionId_fkey"
  FOREIGN KEY ("replacesSubscriptionId") REFERENCES "BillingSubscription"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
