import { notFound } from 'next/navigation';
import ProfileAvatar from '@/components/profile/ProfileAvatar';
import { billingToday, formatBillingDate, formatBillingMonth, formatClp, isBillingOverdue, subscriptionLabel } from '@/lib/billing-format';
import { billingAccountAvailable } from '@/lib/billing-enrollment';
import { catalogueAnnualPrice } from '@/lib/flow';
import { prisma } from '@/lib/prisma';
import { AthleteBillingDialog } from './athlete-billing-dialog';
import { AthletePaymentHistory } from './athlete-payment-history';
import { PaymentFeedback } from './payment-feedback';
import { athleteBillingHref } from './payment-filters';
import { EndSubscription, ReactivateSubscription, SubscriptionCard } from './subscription-form';
import styles from './AthleteBillingModal.module.css';

export async function AthleteBillingDetail({ id, environment, page, backHref, contract, error, saved, admin }: {
  id: string; environment: string; page: number; backHref: string; contract: string; error: string; saved: string; admin: boolean;
}) {
  const scope = { userId: id, environment };
  const now = new Date();
  const today = billingToday(now);
  const currentDate = new Date(today + 'T00:00:00Z');
  const [athlete, subscription, pending] = await Promise.all([
    prisma.user.findUnique({ where: { id }, select: {
      name: true, email: true, image: true, isActive: true,
      billingProfile: { select: { address: true, city: true, region: true, country: true } },
    } }),
    prisma.billingSubscription.findFirst({ where: { ...scope, ...(contract && { id: contract }) },
      orderBy: [{ closedAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'desc' }, { id: 'desc' }],
    }),
    prisma.billingInvoice.findMany({ where: { environment, subscription: scope, status: 'PENDING', amount: { gt: 0 }, isObligation: true },
      orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
      select: { id: true, subscriptionId: true, dueDate: true, amount: true, adminAdjustmentKind: true },
    }),
  ]);
  if (!athlete || (!subscription && (contract || !admin))) notFound();
  const active = subscription && !subscription.closedAt ? subscription : null;
  const [plans, firstInvoice, eligible] = subscription ? await Promise.all([
    (active && admin) || subscription.closedAt ? prisma.plan.findMany({ where: { isActive: true, currency: 'CLP' }, orderBy: { name: 'asc' },
      select: { id: true, name: true, price: true, annualPrice: true } }) : [],
    subscription.startedOn ? null : prisma.billingInvoice.findFirst({
      where: { subscriptionId: subscription.id, environment, isObligation: true }, orderBy: { periodStart: 'asc' }, select: { periodStart: true },
    }),
    subscription.closedAt ? prisma.user.findFirst({ where: { id, ...billingAccountAvailable(environment) },
      select: { billingSubscriptions: { where: { environment, paidUntil: { gte: currentDate } },
        orderBy: { paidUntil: 'desc' }, take: 1, select: { paidUntil: true } } },
    }) : null,
  ]) : [[], null, null];
  const paidThrough = eligible?.billingSubscriptions[0]?.paidUntil;
  const restartFrom = paidThrough ? new Date(paidThrough.getTime() + 86_400_000).toISOString().slice(0, 10) : today;
  const availablePlans = plans.map((item) => ({ ...item, annualPrice: catalogueAnnualPrice(item) }));

  const contractPending = pending.filter((invoice) => invoice.subscriptionId === subscription?.id);
  const outstanding = contractPending.reduce((sum, item) => sum + item.amount, 0);
  const due = contractPending[0]?.dueDate ?? (active && active.amount > 0 && active.paidUntil && !active.cancelAtPeriodEnd
    ? new Date(active.paidUntil.getTime() + 86_400_000) : null);
  const paid = !outstanding && Boolean(subscription && (subscription.amount === 0 ||
    (subscription.paidUntil && (subscription.closedAt || subscription.paidUntil >= currentDate))));
  const name = athlete.name ?? athlete.email ?? 'Atleta';
  const address = [athlete.billingProfile?.address, athlete.billingProfile?.city, athlete.billingProfile?.region, athlete.billingProfile?.country]
    .filter(Boolean).join(', ');
  const condition = subscription?.commercialTerms ?? (subscription?.amount === 0 ? 'SCHOLARSHIP' : 'CATALOGUE');
  const conditionLabel = condition === 'SCHOLARSHIP' ? 'Beca completa' : condition === 'CUSTOM' ? 'Tarifa personalizada' : '';
  const href = (index: number) => athleteBillingHref(id, backHref, index, contract);
  const target = active ? { id: active.id, athleteId: id, returnTo: href(page) } : null;
  const start = subscription?.startedOn ?? firstInvoice?.periodStart ?? (subscription && new Date(billingToday(subscription.createdAt) + 'T00:00:00Z'));
  const coverage = subscriptionLabel(subscription, now);
  const overdue = Boolean(active && isBillingOverdue(active, contractPending[0]?.dueDate ?? null, currentDate));
  const contractState = coverage === 'Cancelada' ? 'Finalizada' : overdue ? 'Vencido' :
    coverage === 'Pendiente de pago' && subscription?.startedOn && subscription.startedOn > currentDate ? 'Programada' : coverage;
  const initials = name.trim().split(/\s+/).slice(0, 2).map((part) => part.charAt(0)).join('').toLocaleUpperCase('es-CL');
  const avatar = <div aria-hidden="true" className={styles.avatar}><ProfileAvatar image={athlete.image} name={name} sizes="51px" fallbackText={initials} /></div>;
  const subtitle = start && <p className={styles.subtitle}>
    <span>Atleta desde {formatBillingMonth(start).toLocaleLowerCase('es-CL')}</span>
    <span className={styles.status} data-paid={paid}>{paid ? 'Pagada' : overdue ? 'Vencido' : 'No pagada'}</span>
  </p>;

  const canEditTerms = admin && active && target && availablePlans.length > 0 &&
    !active.nextConfirmedAt && !active.cancelAtPeriodEnd && !active.providerReplacementPending;
  const canReactivate = eligible && subscription && availablePlans.length > 0;
  const emailInvoice = admin && active && !active.autoRenew && athlete.isActive && athlete.email
    ? contractPending.find((invoice) => !invoice.adminAdjustmentKind) : undefined;

  return <AthleteBillingDialog name={name} closeHref={backHref} avatar={avatar} subtitle={subtitle}>
    <PaymentFeedback {...{ error, saved }} />
    <section aria-labelledby="athlete-personal-details" className={styles.section}>
      <h3 id="athlete-personal-details" className={styles.sectionTitle}>Datos personales</h3>
      <dl className={styles.terms}>
        <div><dt>Nombre</dt><dd>{athlete.name || 'Sin nombre registrado'}</dd></div>
        <div><dt>Correo</dt><dd>{athlete.email || 'Sin correo registrado'}</dd></div>
        <div className="col-span-full"><dt>Dirección</dt><dd>{address || 'Sin dirección registrada'}</dd></div>
      </dl>
    </section>
    <SubscriptionCard key={[saved, subscription?.updatedAt.toISOString()].join(':')}
      summary={subscription ? { planName: subscription.planName, amount: subscription.amount, cycle: subscription.billingCycle, conditionLabel } : null}
      details={<>
        {subscription && <div><dt>Estado del plan</dt><dd>{contractState}</dd></div>}
        {subscription?.paidUntil && <div><dt>{subscription.paidUntil < currentDate ? 'Venció el' : 'Vigente hasta'}</dt><dd>{formatBillingDate(subscription.paidUntil)}</dd></div>}
        <div><dt>{outstanding ? 'Vencimiento pendiente' : 'Próximo vencimiento'}</dt><dd>{due ? formatBillingDate(due) : '—'}</dd></div>
        <div><dt>Renovación</dt><dd>{!active || active.cancelAtPeriodEnd || active.amount === 0 ? 'Sin cobro automático' : active.autoRenew ? 'Automática' : 'Manual'}</dd></div>
        {outstanding > 0 && <div><dt>Saldo pendiente</dt><dd>{formatClp(outstanding)}</dd></div>}
      </>}
      scheduled={active?.nextChangeDate && active.nextPlanName && <p className={styles.extra}>
        {active.providerReplacementPending ? 'Próximo cobro pendiente de confirmación en Flow' : active.nextConfirmedAt ? 'Próxima tarifa programada' :
          active.nextCommercialTerms === 'SCHOLARSHIP' ? 'Beca por confirmar en Flow' : 'Cambio por confirmar'} · {active.nextPlanName} · {formatClp(active.nextAmount ?? 0)} · {formatBillingDate(active.nextChangeDate)}
      </p>}
      editor={canEditTerms ? { target, today, plans: availablePlans,
        firstChargePending: Boolean(active.startedOn && !active.paidUntil && !active.autoRenew && contractPending.length === 1),
        current: { planId: active.planId, amount: active.amount, terms: condition } } : undefined}
      reminder={overdue && target && athlete.isActive && athlete.email ? target : undefined}
      paymentLink={target && emailInvoice ? { target, invoiceId: emailInvoice.id } : undefined}
    />
    <div id="historial" className={styles.section + ' ' + styles.history + ' scroll-mt-4'}>
      <AthletePaymentHistory scope={scope} page={page} returnTo={href(page)} href={(next) => href(next) + '#historial'} admin={admin} />
    </div>
    {target && active && <EndSubscription target={target} flow={Boolean(active.flowSubscriptionId || active.flowCustomerId)} />}
    {canReactivate && <ReactivateSubscription athleteId={id} previousId={subscription.id}
      startsOn={restartFrom} plans={availablePlans} previousCycle={subscription.billingCycle}
      previous={{ planId: subscription.planId, amount: subscription.amount, terms: condition }} />}
  </AthleteBillingDialog>;
}

