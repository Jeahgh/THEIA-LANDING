import type { BillingSubscription } from '@/generated/prisma';
import BillingSubmit from '@/components/profile/BillingSubmit';
import styles from '@/components/profile/BillingWorkspace.module.css';
import { billingToday, formatClp } from '@/lib/billing-format';
import { canEnrollAutoRenew } from '@/lib/flow';
import { enableAutoRenew } from './actions';

type CardSubscription = Pick<BillingSubscription,
  'id' | 'paidUntil' | 'cancelAtPeriodEnd' | 'flowSubscriptionId' | 'providerStartDate' | 'providerEndedAt' | 'nextConfirmedAt' |
  'nextAmount' | 'amount' | 'nextBillingCycle' | 'billingCycle' | 'nextCommercialTerms'>;

export function PaymentCard({ brand, last4, principal = false }: { brand: string | null; last4: string | null; principal?: boolean }) {
  if (!last4 || !/^\d{4}$/.test(last4)) return <span className="inline-flex items-center gap-2.5 text-sm text-text-secondary">
    <span aria-hidden="true" className={styles.cardBrand}><span className={styles.cardMark} /></span>
    Sin tarjeta registrada
  </span>;
  const name = brand?.trim() || 'Tarjeta';
  const logo = /visa/i.test(name) ? <span className={styles.visaMark}>VISA</span> :
    /master\s*card/i.test(name) ? <span className={styles.mastercardMark} /> :
      /amex|american\s*express/i.test(name) ? <span className={styles.amexMark}>AMEX</span> :
        <span className={styles.cardMark} />;

  return <span className="inline-flex min-w-0 flex-wrap items-center gap-2.5 text-sm">
    <span aria-hidden="true" className={styles.cardBrand}>{logo}</span>
    <span className="font-semibold wrap-anywhere text-brand-navy">{name}{' '}
      <span className="whitespace-nowrap tabular-nums">
        <span aria-hidden="true">XXXX </span><span className="sr-only">terminada en </span>{last4}
      </span>
    </span>
    {principal && <span className="rounded-full bg-slate-200/75 px-2.5 py-0.5 text-xs font-medium text-brand-navy">Principal</span>}
  </span>;
}

export function cardRegistrationTerms(subscription: CardSubscription, configured: boolean) {
  if (!configured || !canEnrollAutoRenew() || subscription.cancelAtPeriodEnd || subscription.providerEndedAt || subscription.amount === 0 ||
      subscription.nextCommercialTerms === 'SCHOLARSHIP' || (!subscription.flowSubscriptionId && !subscription.providerStartDate) ||
      !subscription.paidUntil || subscription.paidUntil.toISOString().slice(0, 10) < billingToday()) return null;

  const amount = subscription.nextConfirmedAt ? subscription.nextAmount : subscription.amount;
  const cycle = subscription.nextConfirmedAt ? subscription.nextBillingCycle ?? 'MONTHLY' : subscription.billingCycle;
  return amount !== null ? { amount, cycle } : null;
}

export function CardRegistration({ subscriptionId, terms }: {
  subscriptionId: string;
  terms: NonNullable<ReturnType<typeof cardRegistrationTerms>>;
}) {
  const { amount, cycle } = terms;
  const charge = `${formatClp(amount)} CLP ${cycle === 'ANNUAL' ? 'al año' : 'al mes'}`;
  const label = `Agregar medio de pago para el plan de ${charge}`;
  return <form action={enableAutoRenew}>
    <input type="hidden" name="subscriptionId" value={subscriptionId} />
    <input type="hidden" name="amount" value={amount} />
    <input type="hidden" name="billingCycle" value={cycle} />
    <input type="hidden" name="card" value="add" />
    <BillingSubmit name="consent" value="on" aria-label={label} title={label} className={styles.iconAction} pendingLabel="…">
      <span aria-hidden="true">+</span>
    </BillingSubmit>
  </form>;
}
