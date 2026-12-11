'use client';

import Link from 'next/link';
import { useState } from 'react';
import type { BillingDetails } from '@/components/profile/BillingDetailsFields';
import CheckoutBillingDetails from '@/components/profile/CheckoutBillingDetails';
import BillingSubmit from '@/components/profile/BillingSubmit';
import styles from '@/components/profile/BillingWorkspace.module.css';
import { billingTaxBreakdown, formatBillingVatRate, formatClp, type BillingCycle } from '@/lib/billing-format';

const cycles = [
  { id: 'MONTHLY', label: 'Mensual', description: 'Un mes de entrenamiento' },
  { id: 'ANNUAL', label: 'Anual', description: '12 meses en un solo pago' },
] as const;

type CheckoutAction = (form: FormData) => Promise<void>;

export default function PlanCheckout({ plan, name, email, details, searchEnabled, subscription, annualPrice, testAnnualPrice, initialCycle, action, message, vatBps, firstPeriods }: {
  plan: { id: string; name: string; price: number; modality: string } | null;
  name: string | null;
  email: string | null;
  details: BillingDetails | null;
  searchEnabled: boolean;
  subscription: { planId: string | null; amount: number; cycle: BillingCycle; canResume: boolean; canReplace: boolean; providerEnded: boolean } | null;
  annualPrice: number | null;
  testAnnualPrice: boolean;
  vatBps: number | null;
  firstPeriods: { monthlyEnd: string; annualEnd: string } | null;
  initialCycle: BillingCycle;
  action?: CheckoutAction;
  message?: string;
}) {
  const [cycle, setCycle] = useState<BillingCycle>(annualPrice ? initialCycle : 'MONTHLY');
  const annual = cycle === 'ANNUAL';
  const isSamePlan = Boolean(subscription && plan?.id === subscription.planId && cycle === subscription.cycle);
  const resumesCurrent = Boolean(isSamePlan && subscription?.canResume);
  const amount = resumesCurrent ? subscription?.amount : annual ? annualPrice : plan?.price;
  const breakdown = amount ? billingTaxBreakdown(amount, vatBps) : null;
  const canSubmit = Boolean(action && (!subscription || resumesCurrent || subscription.canReplace && (!isSamePlan || subscription.providerEnded)));
  const status = message ?? 'Esta opción no está disponible con tu suscripción actual. Puedes consultar un cambio con el club.';

  return (
    <>
      <header className="mx-auto mb-8 w-full max-w-[60rem] space-y-3">
        <Link href="/planes" className="text-sm font-semibold text-brand-blue hover:underline">← Volver a planes</Link>
        <h1 className="text-3xl font-bold text-brand-navy sm:text-4xl">Contratar plan</h1>
      </header>
      {!plan || !amount ? <p className="mx-auto max-w-[60rem] text-sm text-text-secondary">Este plan no está disponible.</p> : (
        <form action={action} className="mx-auto grid w-full max-w-[60rem] items-start gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,1fr)_minmax(20rem,0.72fr)]">
          <input type="hidden" name="planId" value={plan.id} />
          <input type="hidden" name="amount" value={amount} />

          <div>
            <h2 className="text-lg font-bold text-brand-navy">{plan.name}</h2>
            <p className="mt-1 text-sm text-text-secondary">{plan.modality}</p>
            <fieldset className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <legend className="mb-2.5 text-sm font-bold text-brand-navy">Período de facturación</legend>
              {cycles.map((option) => {
                const isCurrentPeriod = subscription?.canResume && subscription.planId === plan.id && subscription.cycle === option.id;
                const price = isCurrentPeriod ? subscription.amount : option.id === 'MONTHLY' ? plan.price : annualPrice;
                if (price === null) return null;
                return (
                  <label key={option.id} className="flex cursor-pointer items-start gap-3 rounded-xl border border-border-subtle bg-white p-3.5 text-sm has-checked:border-brand-blue has-checked:bg-brand-blue-pale">
                    <input type="radio" name="billingCycle" value={option.id} checked={cycle === option.id}
                      onChange={() => setCycle(option.id)} className="mt-1 shrink-0 accent-brand-blue" />
                    <span className="grid gap-1">
                      <span className="font-bold text-brand-navy">{option.label}</span>
                      <span className="whitespace-nowrap font-semibold text-brand-navy">{formatClp(price)} CLP</span>
                      <span className="text-xs text-text-secondary">{option.id === 'ANNUAL' && testAnnualPrice ? 'Tarifa de prueba · 12 meses' : option.description}</span>
                    </span>
                  </label>
                );
              })}
            </fieldset>

            {canSubmit && (
              <section className="mt-6 space-y-4 border-t border-border-subtle pt-6" aria-labelledby="billing-details-heading">
                <h2 id="billing-details-heading" className="text-base font-bold text-brand-navy">Datos de facturación</h2>
                <CheckoutBillingDetails details={details} name={name} email={email} searchEnabled={searchEnabled} />
              </section>
            )}
          </div>

          <aside className={styles.surface + ' p-5 sm:p-6'} aria-labelledby="checkout-summary-heading">
            <h2 id="checkout-summary-heading" className="text-lg font-bold text-brand-navy">Resumen del plan</h2>
            <dl aria-live="polite" className="mt-5 space-y-3 text-sm text-text-secondary">
              <div className="flex justify-between gap-3"><dt>Período de facturación</dt><dd>{annual ? 'Anual' : 'Mensual'}</dd></div>
              {!resumesCurrent && firstPeriods && <div className="flex justify-between gap-3">
                <dt>Válido hasta</dt><dd className="text-right">{annual ? firstPeriods.annualEnd : firstPeriods.monthlyEnd}</dd>
              </div>}
              {breakdown && vatBps !== null && <>
                <div className="flex justify-between gap-3"><dt>Subtotal neto</dt><dd className="shrink-0 tabular-nums">{formatClp(breakdown.net)} CLP</dd></div>
                <div className="flex justify-between gap-3"><dt>IVA incluido ({formatBillingVatRate(vatBps)})</dt><dd className="shrink-0 tabular-nums">{formatClp(breakdown.tax)} CLP</dd></div>
              </>}
              <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 border-t border-border-subtle pt-4 text-base font-bold text-brand-navy">
                <dt>Total a pagar hoy</dt><dd className="whitespace-nowrap tabular-nums">{formatClp(amount)} CLP</dd>
              </div>
            </dl>
            {canSubmit ? <>
              <div className="mt-5 flex items-start gap-2.5 text-sm text-text-secondary">
                <input key={cycle} id="billing-terms" type="checkbox" name="terms" required className="mt-1 h-4 w-4 shrink-0 accent-brand-blue" />
                <div>
                  <label htmlFor="billing-terms">Acepto los términos y condiciones de THEIA y el importe mostrado para este período.</label>
                  <a href="/documentos/bases-theia-2026-2027.pdf" target="_blank" rel="noopener noreferrer" className="mt-1 block w-fit font-semibold text-brand-blue underline underline-offset-2">Leer bases y condiciones <span className="sr-only">(abre otra pestaña)</span></a>
                </div>
              </div>
              <div className="mt-5 [&>button]:w-full"><BillingSubmit>Pagar</BillingSubmit></div>
            </> : <div className="mt-5 space-y-3 text-sm text-text-secondary" aria-live="polite">
              <p>{status}</p>
              <Link href="/perfil/mensualidades" className={styles.secondaryLink}>Mis mensualidades</Link>
            </div>}
          </aside>
        </form>
      )}
    </>
  );
}
