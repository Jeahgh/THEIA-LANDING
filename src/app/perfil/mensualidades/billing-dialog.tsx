'use client';

import { useActionState, useId, useRef, useState, type ReactNode } from 'react';
import type { BillingDetails } from '@/components/profile/BillingDetailsFields';
import CheckoutBillingDetails from '@/components/profile/CheckoutBillingDetails';
import BillingSubmit from '@/components/profile/BillingSubmit';
import styles from '@/components/profile/BillingWorkspace.module.css';
import { updateMonthlyBillingDetails } from './actions';

export function BillingDialog({ title, label, icon, className, compact = false, onClosed, children }: {
  title: string;
  label: string;
  icon?: ReactNode;
  className: string;
  compact?: boolean;
  onClosed?: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [open, setOpen] = useState(false);

  return <>
    <button type="button" aria-haspopup="dialog" aria-label={icon ? label : undefined} className={className} onClick={() => {
      ref.current?.showModal();
      setOpen(true);
    }}>{icon ? <span aria-hidden="true">{icon}</span> : label}</button>
    <dialog ref={ref} aria-labelledby={titleId} onClose={() => { setOpen(false); onClosed?.(); }}
      onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close(); }}
      className={'fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto overscroll-contain rounded-2xl border-0 bg-white p-0 text-text-primary shadow-xl backdrop:bg-slate-950/50 ' + (compact ? 'max-w-md' : 'max-w-lg')}>
      <div className={compact ? 'p-5 sm:p-6' : 'p-5 sm:p-7'}>
        <header className="mb-5 flex items-start justify-between gap-4">
          <h2 id={titleId} className={styles.sectionTitle + ' pt-2 font-bold'}>{title}</h2>
          <button type="button" aria-label="Cerrar" onClick={() => ref.current?.close()}
            className="grid size-11 shrink-0 place-items-center rounded-full text-2xl text-text-secondary hover:bg-slate-100">×</button>
        </header>
        {open && children}
      </div>
    </dialog>
  </>;
}

export function BillingDetailsEditor({ details, name, email, searchEnabled }: {
  details: BillingDetails | null;
  name: string | null;
  email: string | null;
  searchEnabled: boolean;
}) {
  return <BillingDialog title="Información de facturación" label="Editar información de facturación" className={styles.iconAction}
    icon={<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="m15 6 3 3M4 20l4.5-.9L20 7.6a2.1 2.1 0 0 0-3-3L5.5 16.1 4 20Z" />
    </svg>}>
    <BillingDetailsForm details={details} name={name} email={email} searchEnabled={searchEnabled} />
  </BillingDialog>;
}

function BillingDetailsForm({ details, name, email, searchEnabled }: {
  details: BillingDetails | null;
  name: string | null;
  email: string | null;
  searchEnabled: boolean;
}) {
  const [state, action] = useActionState(updateMonthlyBillingDetails, null);

  return <form action={action} className="space-y-4">
    <CheckoutBillingDetails details={details} name={name} email={email} searchEnabled={searchEnabled} required={false} />
    {state && <p role={state.ok ? 'status' : 'alert'} className={state.ok ? 'text-sm text-emerald-800' : 'text-sm text-red-700'}>
      {state.ok ? 'Datos de facturación guardados.' : 'Revisa los datos de facturación e inténtalo nuevamente.'}
    </p>}
    <div className="flex justify-end"><BillingSubmit tone="green">Guardar</BillingSubmit></div>
  </form>;
}
