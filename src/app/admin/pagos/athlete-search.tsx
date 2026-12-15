'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { field } from './payment-ui';

export function AthleteSearch({ query, destination }: { query: string; destination: string }) {
  const router = useRouter();
  const [value, setValue] = useState(query);

  useEffect(() => {
    function restore() {
      setValue(new URLSearchParams(window.location.search).get('q') ?? '');
    }
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);

  useEffect(() => {
    if (value.trim() === query) return;
    const timer = window.setTimeout(() => {
      const url = new URL(destination, window.location.origin);
      if (value.trim()) url.searchParams.set('q', value.trim());
      else url.searchParams.delete('q');
      router.replace(url.pathname + '?' + url.searchParams, { scroll: false });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [destination, query, router, value]);

  return <div role="search">
    <label htmlFor="search-athletes" className="sr-only">Buscar atleta por nombre o correo</label>
    <input id="search-athletes" className={field} type="search" value={value} maxLength={120}
      onChange={(event) => setValue(event.target.value)} placeholder="Buscar atleta por nombre o correo" />
  </div>;
}
