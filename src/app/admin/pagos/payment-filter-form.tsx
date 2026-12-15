'use client';

import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';

export default function PaymentFilterForm({ children, label }: { children: ReactNode; label: string }) {
  const router = useRouter();

  return <form action="/admin/pagos" role="search" aria-label={label}
    className="flex w-full flex-wrap items-end gap-3"
    onChange={(event) => {
      if (event.target instanceof HTMLSelectElement) {
        event.currentTarget.requestSubmit();
      }
    }}
    onSubmit={(event) => {
      event.preventDefault();
      const params = new URLSearchParams();
      for (const [key, value] of new FormData(event.currentTarget)) {
        if (typeof value === 'string' && value.trim()) params.set(key, value.trim());
      }
      router.push('/admin/pagos?' + params, { scroll: false });
    }}>
    {children}
  </form>;
}
