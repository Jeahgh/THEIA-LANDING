'use client';

import { useId, useRef, useState } from 'react';
import type { BillingRequest } from '@/generated/prisma';
import { formatBillingDate } from '@/lib/billing-format';
import { requestLabels, requestStatusLabels } from '@/lib/billing-requests';

type Request = Pick<BillingRequest, 'id' | 'kind' | 'status' | 'createdAt' | 'detail' | 'reply'>;

const statusColors = {
  PENDING: 'text-amber-800',
  RESOLVED: 'text-emerald-800',
  REJECTED: 'text-red-800',
} satisfies Record<Request['status'], string>;

export default function RequestList({ requests }: { requests: Request[] }) {
  const [selected, setSelected] = useState<Request | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  return (
    <>
      <ul className="mt-2 divide-y divide-border-subtle">
        {requests.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center justify-between gap-x-4 py-3">
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-brand-navy">{requestLabels[item.kind]}</h3>
              <p className="mt-1 text-xs text-text-secondary">
                {formatBillingDate(item.createdAt)} <span aria-hidden="true">·</span>{' '}
                <span className={statusColors[item.status]}>{requestStatusLabels[item.status]}</span>
              </p>
            </div>
            <button
              type="button"
              aria-haspopup="dialog"
              onClick={() => { setSelected(item); dialog.current?.showModal(); }}
              className="min-h-11 text-sm font-semibold text-brand-blue hover:underline"
            >
              Ver solicitud<span className="sr-only">{' de ' + requestLabels[item.kind]}</span>
            </button>
          </li>
        ))}
      </ul>

      <dialog
        ref={dialog}
        aria-labelledby={titleId}
        onClose={() => setSelected(null)}
        onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close(); }}
        className="fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-y-auto overscroll-contain rounded-2xl border-0 bg-white p-0 text-text-primary shadow-xl backdrop:bg-slate-950/50"
      >
        <div className="p-5 sm:p-7">
          <header className="flex items-start justify-between gap-4">
            <div>
              <h2 id={titleId} className="text-lg font-bold text-brand-navy">{selected ? requestLabels[selected.kind] : 'Solicitud'}</h2>
              {selected && <p className="mt-1 text-sm text-text-secondary">
                {formatBillingDate(selected.createdAt)} <span aria-hidden="true">·</span>{' '}
                <span className={'font-semibold ' + statusColors[selected.status]}>{requestStatusLabels[selected.status]}</span>
              </p>}
            </div>
            <button type="button" aria-label="Cerrar solicitud" onClick={() => dialog.current?.close()} className="grid size-10 shrink-0 place-items-center rounded-full text-xl text-text-secondary hover:bg-slate-100">×</button>
          </header>
          {selected && (
            <div className="mt-5 space-y-4 text-sm">
              <section>
                <h3 className="font-semibold text-brand-navy">Tu mensaje</h3>
                <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{selected.detail}</p>
              </section>
              {selected.reply && <section className="border-t border-border-subtle pt-4">
                <h3 className="font-semibold text-brand-navy">Respuesta del club</h3>
                <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{selected.reply}</p>
              </section>}
            </div>
          )}
        </div>
      </dialog>
    </>
  );
}
