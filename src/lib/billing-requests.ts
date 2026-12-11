import type { BillingAgreementKind, BillingRequestKind, BillingRequestStatus, Prisma } from '@/generated/prisma';

export const requestLabels = {
  BILLING: 'Revisar un cobro',
  SCHOLARSHIP: 'Beca o tarifa especial',
  EXTENSION: 'Aplazamiento',
  INSTALLMENT: 'Abono o fraccionamiento',
  PAUSE: 'Pausa',
  PLAN_CHANGE: 'Cambio de plan',
  OTHER: 'Otros',
} satisfies Record<BillingRequestKind, string>;

export const requestStatusLabels = {
  PENDING: 'En revisión',
  RESOLVED: 'Atendida',
  REJECTED: 'Rechazada',
} satisfies Record<BillingRequestStatus, string>;

export const requestAgreementKinds: Partial<Record<BillingRequestKind, BillingAgreementKind>> = {
  SCHOLARSHIP: 'SCHOLARSHIP',
  EXTENSION: 'EXTENSION',
  INSTALLMENT: 'INSTALLMENT',
  PAUSE: 'PAUSE',
};

export function billingRequestPlanScope(userId: string, environment: string): Prisma.BillingSubscriptionWhereInput {
  return {
    userId,
    environment,
    closedAt: null,
    OR: [{ paidUntil: { not: null } }, { startedOn: { not: null } }],
  };
}

export function parseBillingRequest(form: FormData) {
  const kind = form.get('kind');
  const detail = form.get('detail');
  if (typeof kind !== 'string' || !Object.hasOwn(requestLabels, kind)) return null;
  if (typeof detail !== 'string' || detail.trim().length < 10 || detail.trim().length > 1200) return null;

  return {
    kind: kind as BillingRequestKind,
    detail: detail.trim(),
  };
}
