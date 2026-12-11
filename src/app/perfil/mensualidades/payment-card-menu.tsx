'use client';

import { useEffect, useId, useRef, useState } from 'react';
import BillingSubmit from '@/components/profile/BillingSubmit';
import styles from '@/components/profile/BillingWorkspace.module.css';
import { removeMyBillingCard } from './actions';
import { BillingDialog } from './billing-dialog';

const menuAction = 'flex min-h-10 w-full items-center rounded-md px-3 py-2 text-left text-sm font-medium';

export function PaymentCardMenu({ subscriptionId, principal = false, autoRenew }: {
  subscriptionId: string; principal?: boolean; autoRenew: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    function closeOutside(event: PointerEvent) {
      if (event.target instanceof Node && !container.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open]);

  function closeMenu() {
    setOpen(false);
    trigger.current?.focus();
  }

  return <div ref={container} className="relative shrink-0" onKeyDown={(event) => {
    if (!open || event.key !== 'Escape' || container.current?.querySelector('dialog[open]')) return;
    event.preventDefault();
    closeMenu();
  }}>
    <button ref={trigger} type="button" className={styles.iconAction} aria-label="Opciones de la tarjeta"
      aria-expanded={open} aria-controls={menuId} onClick={() => setOpen(!open)}>
      <span aria-hidden="true">···</span>
    </button>
    <div id={menuId} hidden={!open} className="absolute right-0 top-full z-10 w-56 rounded-lg border border-border-subtle bg-white p-1.5 shadow-lg">
      <button type="button" disabled className={menuAction + ' cursor-default text-slate-400'}
        title={principal ? 'Esta tarjeta ya es la principal.' : 'Esta tarjeta no está vinculada a la renovación del plan vigente.'}>
        Establecer como principal
      </button>
      <BillingDialog title="Eliminar medio de pago" label="Eliminar método de pago"
        className={menuAction + ' text-red-700 hover:bg-red-50'} onClosed={closeMenu} compact>
        <form action={removeMyBillingCard} className="space-y-5">
          <input type="hidden" name="subscriptionId" value={subscriptionId} />
          <div className="space-y-2 text-sm text-text-secondary">
            <p>¿Estás seguro de que quieres eliminar este método de pago?</p>
            {autoRenew && <p>Al eliminarlo, se desactivará la renovación automática.</p>}
          </div>
          <div className="flex justify-end"><BillingSubmit tone="danger">Eliminar</BillingSubmit></div>
        </form>
      </BillingDialog>
    </div>
  </div>;
}
