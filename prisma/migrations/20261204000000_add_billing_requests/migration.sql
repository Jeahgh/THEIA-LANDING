CREATE TYPE "BillingRequestKind" AS ENUM ('BILLING', 'SCHOLARSHIP', 'EXTENSION', 'INSTALLMENT', 'PAUSE', 'PLAN_CHANGE');
CREATE TYPE "BillingRequestStatus" AS ENUM ('PENDING', 'RESOLVED', 'REJECTED');

CREATE TABLE "BillingRequest" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "kind" "BillingRequestKind" NOT NULL,
    "status" "BillingRequestStatus" NOT NULL DEFAULT 'PENDING',
    "period" DATE,
    "detail" TEXT NOT NULL,
    "reply" TEXT,
    "reviewerId" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BillingRequest_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BillingRequest_environment_check" CHECK ("environment" IN ('sandbox', 'production')),
    CONSTRAINT "BillingRequest_review_check" CHECK (
        ("status" = 'PENDING' AND "reviewedAt" IS NULL AND "reply" IS NULL) OR
        ("status" <> 'PENDING' AND "reviewedAt" IS NOT NULL AND "reply" IS NOT NULL)
    ),
    CONSTRAINT "BillingRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "BillingRequest_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "BillingRequest_userId_environment_createdAt_idx" ON "BillingRequest" ("userId", "environment", "createdAt");
CREATE INDEX "BillingRequest_environment_status_createdAt_idx" ON "BillingRequest" ("environment", "status", "createdAt");
CREATE INDEX "BillingRequest_environment_reviewedAt_idx" ON "BillingRequest" ("environment", "reviewedAt");
