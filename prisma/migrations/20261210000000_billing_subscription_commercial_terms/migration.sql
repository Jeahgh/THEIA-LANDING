CREATE TYPE "BillingCommercialTerms" AS ENUM ('CATALOGUE', 'CUSTOM', 'SCHOLARSHIP');

ALTER TABLE "BillingSubscription"
  ADD COLUMN "startedOn" DATE,
  ADD COLUMN "commercialTerms" "BillingCommercialTerms",
  ADD COLUMN "nextCommercialTerms" "BillingCommercialTerms";
