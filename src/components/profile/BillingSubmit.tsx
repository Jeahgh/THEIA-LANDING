'use client';

import { useFormStatus } from 'react-dom';
import type { ComponentProps, ReactNode } from 'react';

export default function BillingSubmit({ children, disabled = false, secondary = false, tone = 'brand', formAction, className, pendingLabel = 'Procesando…', ...buttonProps }: {
  children: ReactNode; disabled?: boolean; secondary?: boolean; tone?: 'brand' | 'green' | 'danger';
  formAction?: (form: FormData) => Promise<void>;
  pendingLabel?: string;
} & Pick<ComponentProps<'button'>, 'name' | 'value' | 'className' | 'title' | 'aria-label'>) {
  const { pending } = useFormStatus();
  const colors = secondary ? 'border border-border-subtle bg-white text-brand-navy hover:bg-brand-blue-pale' :
    tone === 'green' ? 'bg-emerald-700 text-white shadow-sm enabled:hover:bg-emerald-800' :
      tone === 'danger' ? 'bg-red-700 text-white enabled:hover:bg-red-800' :
      'bg-brand-blue text-white shadow-sm hover:bg-brand-blue-vivid';
  return (
    <button {...buttonProps} type="submit" disabled={disabled || pending} formAction={formAction}
      className={className ?? ('inline-flex min-h-11 items-center justify-center rounded-lg px-4 py-2.5 text-sm font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ' + colors)}>
      {pending ? pendingLabel : children}
    </button>
  );
}
