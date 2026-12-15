import { Prisma } from '@/generated/prisma';

// Las dos listas usan el alias s para distinguir una inscripción de una contratación abandonada.
export const billingEnrollmentFilter = Prisma.sql`(
  s."startedOn" IS NOT NULL OR s."paidUntil" IS NOT NULL OR EXISTS (
    SELECT 1 FROM "BillingInvoice" i WHERE i."subscriptionId" = s.id AND i.environment = s.environment
      AND i."isObligation" AND i.status IN ('PENDING', 'PAID', 'WAIVED')
  )
)`;
