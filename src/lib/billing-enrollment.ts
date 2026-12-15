import type { BillingCommercialTerms, Prisma } from '@/generated/prisma';
import { lockBillingAccount } from '@/lib/billing-account-lock';
import { billingServicePeriod, billingToday, type BillingCycle } from '@/lib/billing-format';
import { BillingError, catalogueAnnualPrice, getFlowConfiguration, getFlowEnvironment } from '@/lib/flow';
import { prisma } from '@/lib/prisma';

export type CommercialSelection = { planId: string; terms: BillingCommercialTerms; amount: number };

export function billingAccountAvailable(environment: string, firstDay?: Date): Prisma.UserWhereInput {
  return {
    isActive: true,
    billingSubscriptions: { none: { environment, OR: [{ closedAt: null }, ...(firstDay ? [{ paidUntil: { gte: firstDay } }] : [])] } },
    billingCheckouts: { none: { environment, OR: [{ status: 'OPEN' }, { status: 'REVIEW', reviewedAt: null }] } },
  };
}

export async function readCommercialPlan(db: Pick<Prisma.TransactionClient, 'plan'>, selection: CommercialSelection, cycle: BillingCycle) {
  const plan = await db.plan.findFirst({
    where: { id: selection.planId, isActive: true, currency: 'CLP' },
    select: { id: true, name: true, price: true, annualPrice: true },
  });
  if (!plan) throw new BillingError('Selecciona un plan disponible.');
  const amount = selection.terms === 'SCHOLARSHIP' ? 0 : selection.terms === 'CUSTOM' ? selection.amount :
    cycle === 'ANNUAL' ? catalogueAnnualPrice(plan) : plan.price;
  if (amount === null || (selection.terms !== 'SCHOLARSHIP' && (!Number.isSafeInteger(amount) || amount < 350 || amount > 2_147_483_647))) {
    throw new BillingError('Ingresa una tarifa válida en pesos chilenos.');
  }
  if (selection.terms === 'CATALOGUE' && amount !== selection.amount) {
    throw new BillingError('El precio del catálogo cambió. Revisa el importe antes de continuar.');
  }
  return { id: plan.id, name: plan.name, amount, cycle };
}

export function initialObligation(environment: string, plan: { name: string; amount: number; cycle: BillingCycle }, startsOn: Date) {
  const { start, end } = billingServicePeriod(startsOn.toISOString().slice(0, 10), plan.cycle);
  return { environment, planName: plan.name, amount: plan.amount, periodStart: start, periodEnd: end, dueDate: start };
}

export async function enrollBillingAthlete(userId: string, actorId: string, selection: CommercialSelection, startsOn: Date,
  previous?: { id: string; cycle: BillingCycle }) {
  const environment = getFlowEnvironment();
  const today = new Date(billingToday() + 'T00:00:00Z');
  if (startsOn < today) throw new BillingError('El inicio debe ser hoy o una fecha posterior.');
  return prisma.$transaction(async (tx) => {
    await lockBillingAccount(tx, userId, environment);
    if (previous) {
      const ended = await tx.billingSubscription.findFirst({
        where: { id: previous.id, userId, environment, closedAt: { not: null } }, select: { id: true },
      });
      if (!ended) throw new BillingError('Selecciona una suscripción finalizada de este atleta.');
    }
    const user = await tx.user.findFirst({
      where: { id: userId, ...billingAccountAvailable(environment, previous ? startsOn : today) },
      select: { id: true, email: true },
    });
    if (!user) throw new BillingError(previous ? 'Revisa si el atleta tiene una suscripción, un período pagado o un pago en curso.' :
      'El usuario ya tiene una suscripción o una contratación en curso.');
    const plan = await readCommercialPlan(tx, selection, previous?.cycle ?? 'MONTHLY');
    if (plan.amount > 0) {
      if (!user.email) throw new BillingError('El atleta necesita un correo para recibir el pago.');
      getFlowConfiguration();
    }
    const subscription = await tx.billingSubscription.create({ data: {
      userId, environment, planId: plan.id, planName: plan.name, amount: plan.amount,
      startedOn: startsOn, billingCycle: plan.cycle, commercialTerms: selection.terms,
      ...(plan.amount > 0 && { providerStartDate: startsOn, invoices: { create: initialObligation(environment, plan, startsOn) } }),
    } });
    await tx.billingEvent.create({ data: {
      userId, environment, actorId, reference: subscription.id, kind: previous ? 'Suscripción reactivada' : 'Suscripción registrada',
      detail: { plan: plan.name, amount: plan.amount, terms: selection.terms, start: startsOn.toISOString().slice(0, 10),
        ...(previous && { previousSubscriptionId: previous.id }) },
    } });
    return subscription;
  });
}
