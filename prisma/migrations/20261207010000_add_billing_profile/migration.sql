CREATE TABLE "BillingProfile" (
    "userId" TEXT NOT NULL,
    "name" TEXT,
    "address" TEXT,
    "city" TEXT,
    "country" TEXT,

    CONSTRAINT "BillingProfile_pkey" PRIMARY KEY ("userId")
);

ALTER TABLE "BillingProfile" ADD CONSTRAINT "BillingProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
