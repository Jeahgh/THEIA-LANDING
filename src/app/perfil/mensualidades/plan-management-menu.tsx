'use client';

import { useEffect, useId, useRef, useState } from 'react';
import BillingSubmit from '@/components/profile/BillingSubmit';
import styles from '@/components/profile/BillingWorkspace.module.css';
import { formatClp, type BillingCycle } from '@/lib/billing-format';
import { cancelMySubscription, disableAutoRenew, enableAutoRenew } from './actions';
import { BillingDialog } from './billing-dialog';

type Registration = { amount: number; cycle: BillingCycle };
type Selection = 'cancel' | 'enable' | 'disable';

const optionClass = 'flex min-h-11 w-full flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg px-3 py-2 text-left text-sm font-semibold text-black hover:bg-slate-100';

function RenewalStatus({ active }: { active: boolean }) {
  const colors = active ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-red-200 bg-red-50 text-red-800';
  return <span className={`ml-auto shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${colors}`}>
    {active ? 'Activada' : 'Desactivada'}
  </span>;
}

function CardAuthorization({ subscriptionId, registration }: { subscriptionId: string; registration: Registration }) {
  return <>
    <input type="hidden" name="subscriptionId" value={subscriptionId} />
    <input type="hidden" name="amount" value={registration.amount} />
    <input type="hidden" name="billingCycle" value={registration.cycle} />
  </>;
}

export default function PlanManagementMenu({ subscriptionId, accessUntil, autoRenew, hasCard, registration }: {
  subscriptionId: string; accessUntil: string | null; autoRenew: boolean; hasCard: boolean; registration: Registration | null;
}) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const prompt = useRef<HTMLParagraphElement>(null);
  const promptId = useId();
  useEffect(() => {
    if (selection) prompt.current?.focus();
  }, [selection]);

  const confirmations = {
    cancel: {
      action: cancelMySubscription,
      prompt: '¿Quieres dar de baja el plan?',
      detail: accessUntil ? `Tendrás acceso hasta el ${accessUntil}.` : 'Tu suscripción finalizará.',
    },
    enable: {
      action: enableAutoRenew,
      prompt: registration ? 'Para activar la renovación automática, vincula un medio de pago.' :
        'El registro de medios de pago no está disponible por ahora.',
      detail: null,
    },
    disable: {
      action: disableAutoRenew,
      prompt: '¿Quieres desactivar la renovación automática?',
      detail: `${accessUntil ? `Tu plan seguirá activo hasta el ${accessUntil}. ` : ''}Se desvinculará tu tarjeta.`,
    },
  };
  const confirmation = selection && confirmations[selection];
  const linkingCard = selection === 'enable';
  const endingPlan = selection === 'cancel';
  const canContinue = !linkingCard || registration !== null;

  return <BillingDialog compact title="Gestión del plan"
    label="Abrir opciones de gestión del plan" icon="···" className={styles.iconAction} onClosed={() => setSelection(null)}>
    {!confirmation ? <ul className="space-y-1">
      <li><button type="button" className={optionClass} onClick={() => setSelection('cancel')}>Dar de baja</button></li>
      <li>{!autoRenew && hasCard && registration ? <form action={enableAutoRenew}>
        <CardAuthorization subscriptionId={subscriptionId} registration={registration} />
        <input type="hidden" name="card" value="linked" />
        <BillingSubmit name="consent" value="on" className={optionClass} pendingLabel="Activando…"
          title={`Activar renovación automática de ${formatClp(registration.amount)} CLP ${registration.cycle === 'ANNUAL' ? 'al año' : 'al mes'}`}>
          <span>Renovación automática</span>
          <RenewalStatus active={false} />
        </BillingSubmit>
      </form> : <button type="button" className={optionClass}
        onClick={() => setSelection(autoRenew ? 'disable' : 'enable')}>
        <span>Renovación automática</span>
        <RenewalStatus active={autoRenew} />
      </button>}</li>
    </ul> : <form action={canContinue ? confirmation.action : undefined} aria-describedby={promptId}>
      {linkingCard ? registration && <CardAuthorization subscriptionId={subscriptionId} registration={registration} /> :
        <input type="hidden" name="subscriptionId" value={subscriptionId} />}
      <div className="space-y-2 text-left">
        <p id={promptId} ref={prompt} tabIndex={-1} className="text-base font-normal leading-relaxed text-text-primary focus:outline-none">
          {confirmation.prompt}
        </p>
        {confirmation.detail && <p className="text-sm leading-relaxed text-text-secondary">{confirmation.detail}</p>}
      </div>
      <div className="mt-7 flex flex-wrap justify-end gap-2.5">
        <button type="button" className={styles.monthlyAction} onClick={() => setSelection(null)}>Volver</button>
        {canContinue && <BillingSubmit tone={endingPlan ? 'danger' : 'green'} name={linkingCard ? 'consent' : undefined}
          value={linkingCard ? 'on' : undefined}>{endingPlan ? 'Confirmar baja' : 'Continuar'}</BillingSubmit>}
      </div>
    </form>}
  </BillingDialog>;
}
