'use client';

import { useActionState, useEffect, useState } from 'react';
import { useAdminModal } from '@/components/admin/AdminModal';
import BillingSubmit from '@/components/profile/BillingSubmit';
import styles from '@/components/profile/BillingWorkspace.module.css';
import { billingToday, formatClp } from '@/lib/billing-format';
import { registerManualPayment } from './actions';
import { field } from './payment-ui';

type PendingInvoice = { id: string; period: string; amount: number; adjustment: string | null };

export default function InvoiceControls({ invoices, athleteId }: { invoices: PendingInvoice[]; athleteId: string }) {
  const [selected, select] = useState(invoices[0]?.id);
  const [kind, setKind] = useState('TRANSFER');
  const [result, submit, saving] = useActionState(registerManualPayment, null);
  const setBusy = useAdminModal()?.setBusy;
  useEffect(() => {
    setBusy?.(saving);
    return () => setBusy?.(false);
  }, [saving, setBusy]);
  const invoice = invoices.find((item) => item.id === selected) ?? invoices[0];
  const waiver = kind === 'WAIVER';

  return <div className="space-y-2 border-t border-border-subtle pt-3">
    {result && <p role={result.ok ? 'status' : 'alert'} className={'text-sm ' + (result.ok ? 'text-emerald-800' : 'text-red-700')}>{result.message}</p>}
    {invoice ? <details className="max-w-lg">
      <summary className="w-fit cursor-pointer py-1 font-semibold text-brand-blue">Registrar pago manual</summary>
      <form action={submit} className="mt-3 space-y-3">
        <input type="hidden" name="athleteId" value={athleteId} />
        <input type="hidden" name="invoiceId" value={invoice.id} />
        <label className={styles.label}>Obligación<select className={field} value={invoice.id} onChange={(event) => { select(event.target.value); setKind('TRANSFER'); }}>
          {invoices.map((item) => <option key={item.id} value={item.id}>{item.period} · {formatClp(item.amount)}</option>)}
        </select></label>
        {invoice.adjustment ? <>
          <input type="hidden" name="kind" value="RETRY" />
          <p className="text-sm text-text-secondary">La operación quedó pendiente de confirmación.</p>
        </> : <fieldset className="space-y-3">
          <label className={styles.label}>Acción<select className={field} name="kind" value={kind} onChange={(event) => setKind(event.target.value)}>
            <option value="TRANSFER">Registrar transferencia</option><option value="OTHER_PAYMENT">Registrar otro pago directo</option><option value="WAIVER">Condonar mensualidad</option>
          </select></label>
          {waiver ? <>
            <input type="hidden" name="amount" value={invoice.amount} />
            <p className="text-sm text-text-secondary">Esta obligación quedará con saldo $0 y se registrará como condonada.</p>
          </> : <div className="grid gap-3 sm:grid-cols-2">
            <label className={styles.label}>Importe recibido en CLP<input className={field} key={invoice.id} type="number" name="amount" min={invoice.amount} max={invoice.amount} defaultValue={invoice.amount} required /></label>
            <label className={styles.label}>Fecha del pago<input className={field} type="date" name="paymentDate" max={billingToday()} defaultValue={billingToday()} required /></label>
          </div>}
          {!waiver && <label className={styles.label}>Referencia del pago<input className={field} name="reference" required minLength={3} maxLength={100} /></label>}
          <label className={styles.label}>{waiver ? 'Motivo' : 'Observación (opcional)'}
            <textarea className={field} name="note" key={waiver ? 'reason' : 'note'} rows={2} required={waiver} minLength={waiver ? 3 : undefined} maxLength={380} />
          </label>
          {!waiver && <label className="flex items-start gap-2"><input type="checkbox" name="acknowledge" required />Verifiqué el pago y el importe recibido.</label>}
        </fieldset>}
        <BillingSubmit>{invoice.adjustment ? 'Reintentar ajuste' : waiver ? 'Confirmar condonación' : 'Confirmar pago'}</BillingSubmit>
      </form>
    </details> : <p className="text-sm text-text-secondary">No hay obligaciones disponibles para registrar un pago.</p>}
  </div>;
}

