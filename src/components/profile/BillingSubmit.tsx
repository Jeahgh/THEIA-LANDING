'use client';

import { useFormStatus } from 'react-dom';

export default function BillingSubmit({ children, disabled = false, secondary = false }: {
  children: React.ReactNode; disabled?: boolean; secondary?: boolean;
}) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={disabled || pending}
      className={'inline-flex min-h-11 items-center justify-center rounded-lg px-4 py-2.5 text-sm font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ' +
        (secondary ? 'border border-border-subtle bg-white text-brand-navy hover:bg-brand-blue-pale' :
          'bg-brand-blue text-white shadow-sm hover:bg-brand-blue-vivid')}>
      {pending ? 'Procesando…' : children}
    </button>
  );
}
