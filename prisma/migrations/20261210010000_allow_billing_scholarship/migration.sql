ALTER TABLE "BillingSubscription"
  DROP CONSTRAINT "BillingSubscription_valid_amount",
  ADD CONSTRAINT "BillingSubscription_valid_amount" CHECK (
    "currency" = 'CLP' AND
    CASE WHEN "commercialTerms" = 'SCHOLARSHIP'
      THEN "amount" = 0 AND "flowSubscriptionId" IS NULL AND NOT "autoRenew"
      ELSE "amount" > 0
    END
  );
