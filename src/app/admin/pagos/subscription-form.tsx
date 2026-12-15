'use client';

import { type ReactNode, useActionState, useEffect, useId, useState } from 'react';
import type { BillingCommercialTerms } from '@/generated/prisma';
import AdminModal, { useAdminModal } from '@/components/admin/AdminModal';
import PlanPriceInput from '@/components/admin/PlanPriceInput';
import BillingSubmit from '@/components/profile/BillingSubmit';
import styles from '@/components/profile/BillingWorkspace.module.css';
import { formatClp, isBillingCycle, type BillingCycle } from '@/lib/billing-format';
import { cancelBillingAthlete, emailBillingObligation, reactivateBillingAthlete, registerBillingAthlete, saveBillingTerms, sendOverduePaymentReminder } from './subscription-actions';
import { field } from './payment-ui';
import modalStyles from './AthleteBillingModal.module.css';
import { RegistrationUserSearch, type RegistrationCandidate } from './registration-user-search';

export type SubscriptionPlan = { id: string; name: string; price: number; annualPrice: number | null };
type ActionResult = { ok: boolean; message: string } | null;
type SubscriptionTarget = { id: string; athleteId: string; returnTo: string };
type Terms = { planId: string | null; amount: number; terms: BillingCommercialTerms };

const termsOptions: { id: BillingCommercialTerms; label: string }[] = [
  { id: 'CATALOGUE', label: 'Precio de catálogo' },
  { id: 'CUSTOM', label: 'Tarifa personalizada' },
  { id: 'SCHOLARSHIP', label: 'Beca completa' },
];

function Result({ result }: { result: ActionResult }) {
  if (!result) return null;
  return <p role={result.ok ? 'status' : 'alert'} className={result.ok ? 'text-sm text-emerald-700' : 'text-sm text-red-700'}>{result.message}</p>;
}

function TermsFields({ plans, today, cycle = 'MONTHLY', current, registering }: {
  plans: SubscriptionPlan[]; today: string; cycle?: BillingCycle;
  current?: Terms;
  registering?: boolean;
}) {
  const amountId = useId();
  const [planId, setPlanId] = useState(current?.planId ?? (plans.length === 1 ? plans[0].id : ''));
  const [terms, setTerms] = useState<BillingCommercialTerms>(current?.terms ?? 'CATALOGUE');
  const [custom, setCustom] = useState(current?.terms === 'CUSTOM' ? String(current.amount) : '');
  const plan = plans.find((item) => item.id === planId);
  const catalogue = cycle === 'ANNUAL' ? plan?.annualPrice : plan?.price;
  const quote = terms === 'SCHOLARSHIP' ? 0 : terms === 'CUSTOM' ? Number(custom) : catalogue;
  const needsDate = registering || (current?.terms === 'SCHOLARSHIP' && terms !== 'SCHOLARSHIP');
  const priceLabel = cycle === 'ANNUAL' ? 'Tarifa anual' : 'Mensualidad';

  return <>
    <label className={styles.label}>Plan<select name="planId" className={field} value={planId} onChange={(e) => setPlanId(e.target.value)} required>
      <option value="" disabled>Seleccionar plan</option>
      {plans.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select></label>
    <fieldset className="space-y-2">
      <legend className="mb-2 text-sm font-bold text-brand-navy">Condición comercial</legend>
      {termsOptions.map((option) => <label key={option.id} className="flex items-center gap-2 text-sm">
        <input type="radio" name="terms" value={option.id} checked={terms === option.id} onChange={() => setTerms(option.id)} />{option.label}
      </label>)}
    </fieldset>
    {terms === 'CUSTOM' ? <label className={styles.label}>{priceLabel} en CLP
      <span className="relative block">
        <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-text-secondary">$</span>
        <PlanPriceInput id={amountId} name={null} className={field + ' pl-8!'} value={custom} onValueChange={setCustom} />
      </span>
    </label> : null}
    <input type="hidden" name="amount" value={terms === 'CUSTOM' ? custom : quote ?? ''} />
    {needsDate && <label className={styles.label}>{registering ? 'Fecha de inicio' : 'Fecha del primer cobro'}
      <input type="date" name="startsOn" className={field} min={today} defaultValue={today} required />
    </label>}
    <dl className="flex justify-between gap-4 border-t border-border-subtle pt-3 text-sm">
      <dt>{priceLabel}</dt>
      <dd className="font-bold tabular-nums text-brand-navy">{plan && quote !== undefined && quote !== null && (terms !== 'CUSTOM' || custom) ? formatClp(quote) : '—'}</dd>
    </dl>
    {registering && terms !== 'SCHOLARSHIP' && <label className="flex items-center gap-2 text-sm">
      <input name="sendLink" type="checkbox" defaultChecked />Enviar enlace de pago al correo del atleta
    </label>}
  </>;
}

export function RegisterBillingAthlete({ plans, today, backHref }: { plans: SubscriptionPlan[]; today: string; backHref: string }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return <>
    <button type="button" onClick={() => setOpen(true)} className="inline-flex min-h-10 items-center rounded-lg bg-emerald-700 px-4 text-sm font-bold text-white hover:bg-emerald-800">
      Registrar
    </button>
    {open && <RegisterDialog {...{ plans, today, backHref, close }} />}
  </>;
}

function RegisterDialog({ plans, today, backHref, close }: {
  plans: SubscriptionPlan[]; today: string; backHref: string; close: () => void;
}) {
  const [user, setUser] = useState<RegistrationCandidate | null>(null);
  const [result, submit, pending] = useActionState(registerBillingAthlete, null);
  return <AdminModal title="Asociar usuario a un plan" onClose={() => { if (!pending) close(); }}>
    {plans.length ? <form action={submit} className="space-y-4">
      <input type="hidden" name="returnTo" value={backHref} />
      <input type="hidden" name="athleteId" value={user?.id ?? ''} />
      <RegistrationUserSearch selected={user} onSelect={setUser} disabled={pending} />
      <TermsFields plans={plans} today={today} registering />
      <Result result={result} />
      <div className="flex justify-end"><BillingSubmit tone="green" disabled={!user}>Asociar plan</BillingSubmit></div>
    </form> : <p className="text-sm text-text-secondary">No hay planes disponibles para asociar.</p>}
  </AdminModal>;
}

function TargetFields({ target }: { target: SubscriptionTarget }) {
  return <>
    <input type="hidden" name="subscriptionId" value={target.id} />
    <input type="hidden" name="athleteId" value={target.athleteId} />
    <input type="hidden" name="returnTo" value={target.returnTo} />
  </>;
}

export function ReactivateSubscription({ athleteId, previousId, startsOn, plans, previousCycle, previous }: {
  athleteId: string; previousId: string; startsOn: string; plans: SubscriptionPlan[]; previousCycle: BillingCycle; previous: Terms;
}) {
  const [cycle, setCycle] = useState(previousCycle);
  const [result, submit, pending] = useActionState(reactivateBillingAthlete, null);
  const setBusy = useAdminModal()?.setBusy;
  useEffect(() => {
    setBusy?.(pending);
    return () => setBusy?.(false);
  }, [pending, setBusy]);
  const preferredPlan = plans.some((item) => item.id === previous.planId) ? previous.planId : null;
  const current: Terms = { planId: preferredPlan, amount: previous.amount, terms: cycle === previousCycle ? previous.terms : 'CATALOGUE' };

  return <details>
    <summary className="w-fit cursor-pointer list-none rounded-lg border border-border-subtle px-3 py-2 font-bold text-brand-navy hover:bg-brand-blue-pale [&::-webkit-details-marker]:hidden">
      Reactivar suscripción
    </summary>
    <form action={submit} className="mt-3 max-w-xl space-y-4 border-t border-border-subtle pt-4">
      <input type="hidden" name="athleteId" value={athleteId} />
      <input type="hidden" name="previousSubscriptionId" value={previousId} />
      <label className={styles.label}>Período de cobro
        <select name="billingCycle" className={field} value={cycle} onChange={(event) => {
          if (isBillingCycle(event.target.value)) setCycle(event.target.value);
        }}>
          <option value="MONTHLY">Mensual</option>
          <option value="ANNUAL">Anual</option>
        </select>
      </label>
      <TermsFields key={cycle} plans={plans} today={startsOn} cycle={cycle} current={current} registering />
      <Result result={result} />
      <BillingSubmit tone="green">Confirmar reactivación</BillingSubmit>
    </form>
  </details>;
}

type SubscriptionSummary = { planName: string; amount: number; cycle: BillingCycle; conditionLabel: string };
type SubscriptionEdit = { plans: SubscriptionPlan[]; today: string; target: SubscriptionTarget; current: Terms; firstChargePending: boolean };
type PaymentLinkTarget = { target: SubscriptionTarget; invoiceId: string };

function SendPaymentLink({ target, invoiceId }: PaymentLinkTarget) {
  const [result, submit, pending] = useActionState(emailBillingObligation, null);

  return <form action={submit} className="flex flex-wrap items-center gap-x-3 gap-y-1">
    <input type="hidden" name="subscriptionId" value={target.id} />
    <input type="hidden" name="athleteId" value={target.athleteId} />
    <input type="hidden" name="invoiceId" value={invoiceId} />
    <BillingSubmit className={styles.monthlyAction} pendingLabel="Enviando.">Enviar enlace de pago</BillingSubmit>
    <Result result={pending ? null : result} />
  </form>;
}

function OverduePaymentReminder({ target }: { target: SubscriptionTarget }) {
  const [result, submit, pending] = useActionState(sendOverduePaymentReminder, null);
  const [dismissedResult, setDismissedResult] = useState<ActionResult>(null);

  useEffect(() => {
    if (!result?.ok) return;
    const timeout = window.setTimeout(() => setDismissedResult(result), 3000);
    return () => window.clearTimeout(timeout);
  }, [result]);

  return <form action={submit} className="ml-auto flex min-w-0 flex-col items-end gap-1 text-right">
    <input type="hidden" name="subscriptionId" value={target.id} />
    <input type="hidden" name="athleteId" value={target.athleteId} />
    <BillingSubmit className={styles.monthlyAction} pendingLabel="Enviando…">Enviar recordatorio</BillingSubmit>
    <Result result={pending || result === dismissedResult ? null : result} />
  </form>;
}

export function SubscriptionCard({ summary, details, scheduled, editor, reminder, paymentLink }: {
  summary: SubscriptionSummary | null;
  details: ReactNode;
  scheduled: ReactNode;
  editor?: SubscriptionEdit;
  reminder?: SubscriptionTarget;
  paymentLink?: PaymentLinkTarget;
}) {
  const [editing, setEditing] = useState(false);
  const contentId = useId();
  return <section aria-labelledby="contract-details" className={modalStyles.section}>
    <div className={modalStyles.subscriptionHeader}>
      <h3 className={modalStyles.sectionTitle} id="contract-details">Suscripción</h3>
      {editor && <button type="button" className={modalStyles.subscriptionIcon} aria-label={editing ? 'Cerrar edición' : 'Editar suscripción'}
        title={editing ? 'Cerrar edición' : 'Editar suscripción'} aria-expanded={editing} aria-controls={contentId}
        onClick={() => setEditing(!editing)}>
        <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="m16 5 3 3M4 20l4.5-1 11-11a2.1 2.1 0 0 0-3-3l-11 11L4 20Z" />
        </svg>
      </button>}
      {reminder && <OverduePaymentReminder target={reminder} />}
    </div>
    <div id={contentId} className={modalStyles.subscriptionCard}>
      {editing && editor && summary ? <EditSubscription summary={summary} details={details} editor={editor} onCancel={() => setEditing(false)} />
        : summary ? <SubscriptionOverview summary={summary} details={details} />
          : <p className={modalStyles.muted}>Este atleta no tiene una suscripción registrada.</p>}
      {scheduled}
      {paymentLink && <SendPaymentLink key={paymentLink.invoiceId} {...paymentLink} />}
    </div>
  </section>;
}

function SubscriptionOverview({ summary, details, amountInput }: {
  summary: SubscriptionSummary; details: ReactNode; amountInput?: { id: string; field: ReactNode };
}) {
  const priceLabel = summary.cycle === 'ANNUAL' ? 'Tarifa anual' : 'Mensualidad';
  return <dl className={modalStyles.terms}>
    <div><dt>Plan contratado</dt><dd>{summary.planName}</dd></div>
    <div>
      <dt>{amountInput ? <label htmlFor={amountInput.id}>{priceLabel}</label> : priceLabel}</dt>
      <dd>{amountInput?.field ?? formatClp(summary.amount)}</dd>
    </div>
    {details}
    {!amountInput && summary.conditionLabel && <div><dt>Condición comercial</dt><dd>{summary.conditionLabel}</dd></div>}
  </dl>;
}

function EditSubscription({ summary, details, editor, onCancel }: {
  summary: SubscriptionSummary; details: ReactNode; editor: SubscriptionEdit; onCancel: () => void;
}) {
  const { plans, today, target, current, firstChargePending } = editor;
  const amountId = useId();
  const [result, submit, pending] = useActionState(saveBillingTerms, null);
  const [planId, setPlanId] = useState(plans.some((plan) => plan.id === current.planId) ? current.planId ?? '' : '');
  const [terms, setTerms] = useState(current.terms);
  const [custom, setCustom] = useState(String(current.amount));
  const plan = plans.find((item) => item.id === planId);
  const catalogue = summary.cycle === 'ANNUAL' ? plan?.annualPrice : plan?.price;
  const amount = terms === 'CUSTOM' ? custom : terms === 'SCHOLARSHIP' ? '0' : String(catalogue ?? '');
  const validAmount = terms === 'SCHOLARSHIP' || (Number(amount) >= 350 && Number(amount) <= 2_147_483_647);

  return <form action={submit} className="space-y-4">
    <TargetFields target={target} />
    <input type="hidden" name="amount" value={amount} />
    <SubscriptionOverview summary={summary} details={details} amountInput={{ id: amountId, field: (
      <span className={modalStyles.amountField}>
        <span aria-hidden="true">$</span>
        <PlanPriceInput id={amountId} name={null} value={amount} className={modalStyles.amountInput} onValueChange={(digits) => {
          setCustom(digits);
          setTerms('CUSTOM');
        }} />
      </span>
    ) }} />
    <div className={modalStyles.terms}>
      <label className={styles.label}>Plan<select name="planId" className={field} value={planId} onChange={(event) => setPlanId(event.target.value)} required>
        <option value="" disabled>Seleccionar plan</option>
        {plans.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <label className={styles.label}>Condición comercial
        <select name="terms" className={field} value={terms} onChange={(event) => {
          const option = termsOptions.find((item) => item.id === event.target.value);
          if (option) setTerms(option.id);
        }}>
          {termsOptions.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
        </select>
      </label>
      {current.terms === 'SCHOLARSHIP' && terms !== 'SCHOLARSHIP' && <label className={styles.label}>Fecha del primer cobro
        <input type="date" name="startsOn" className={field} min={today} defaultValue={today} required />
      </label>}
    </div>
    {firstChargePending && planId && validAmount && Number(amount) > 0 && (Number(amount) !== current.amount || planId !== current.planId) &&
      <p className="text-sm text-text-secondary">Al guardar, se anulará el primer cobro anterior y se enviará un enlace con el importe actualizado.</p>}
    <Result result={result} />
    <div className="flex flex-wrap items-center justify-end gap-3">
      <button type="button" disabled={pending} onClick={onCancel} className="text-sm font-semibold text-text-secondary hover:underline">Cancelar</button>
      <BillingSubmit tone="green" disabled={!planId || !validAmount}>Guardar</BillingSubmit>
    </div>
  </form>;
}

export function EndSubscription({ target, flow }: { target: SubscriptionTarget; flow: boolean }) {
  const [result, submit] = useActionState(cancelBillingAthlete, null);
  return <details>
    <summary className={modalStyles.endRow}>
      <span><strong>Dar de baja</strong><span className={modalStyles.muted}>Finalizar la suscripción del atleta.</span></span>
      <span className={modalStyles.endButton} aria-hidden="true">Dar de baja</span>
    </summary>
    <form action={submit} className="mt-2 max-w-xl space-y-3">
      <TargetFields target={target} />
      <p className="text-sm text-text-secondary">La suscripción terminará hoy.{flow && ' Flow deberá confirmar el cierre de las renovaciones.'}</p>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="acknowledge" required />Confirmo la baja de esta suscripción.</label>
      <Result result={result} />
      <BillingSubmit tone="danger">Confirmar baja</BillingSubmit>
    </form>
  </details>;
}
