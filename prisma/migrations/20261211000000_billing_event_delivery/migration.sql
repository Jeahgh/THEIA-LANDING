ALTER TABLE "BillingEvent"
ADD COLUMN "notificationClaimedAt" TIMESTAMP(3),
ADD COLUMN "notificationSentAt" TIMESTAMP(3);

CREATE INDEX "BillingEvent_pending_notification_idx"
ON "BillingEvent"("environment", "kind", "notificationSentAt", "createdAt");
