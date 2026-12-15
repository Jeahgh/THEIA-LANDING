'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { billingCountry, searchBillingCountries } from '@/lib/billing-address';
import styles from './BillingWorkspace.module.css';

export default function BillingCountryField({ value, selectedCode, onChange, onSelect, required = true }: {
  value: string;
  selectedCode?: string;
  required?: boolean;
  onChange: (country: string) => void;
  onSelect: (country: { code: string; name: string }) => void;
}) {
  const id = useId();
  const listId = id + '-countries';
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [edited, setEdited] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const options = open ? searchBillingCountries(edited ? value : '') : [];

  useEffect(() => {
    const country = billingCountry(value);
    input.current?.setCustomValidity(!value || (country && selectedCode === country.code) ? '' : 'Selecciona un país de la lista.');
  }, [value, selectedCode]);

  useEffect(() => {
    if (highlight >= 0) list.current?.children[highlight]?.scrollIntoView({ block: 'nearest' });
  }, [highlight]);

  function close() {
    setOpen(false);
    setEdited(false);
    setHighlight(-1);
  }

  function select(country: { code: string; name: string }) {
    input.current?.setCustomValidity('');
    onSelect(country);
    close();
  }

  return <div className="sm:col-span-2">
    <label htmlFor={id} className={`${styles.label} mb-1.5`}>País</label>
    <div className="relative" onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) {
        const country = billingCountry(value);
        if (country) select(country);
        else close();
      }
    }}>
      <input ref={input} id={id} className={`${styles.field} ${styles.countryField}`} name="billingCountry" value={value}
        required={required} autoComplete="off" maxLength={100} placeholder="Busca un país" role="combobox" aria-autocomplete="list"
        aria-expanded={open} aria-controls={open ? listId : undefined}
        aria-activedescendant={open && highlight >= 0 && options[highlight] ? `${listId}-${options[highlight].code}` : undefined}
        onFocus={(event) => { setOpen(true); setEdited(Boolean(value && !billingCountry(value))); event.target.select(); }}
        onClick={() => { if (!open) setOpen(true); }}
        onChange={(event) => {
          const next = event.target.value;
          onChange(next);
          setOpen(true);
          setEdited(true);
          setHighlight(-1);
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!open) {
              setOpen(true);
              setHighlight(event.key === 'ArrowDown' ? 0 : -1);
            } else if (options.length) {
              setHighlight((current) => event.key === 'ArrowDown' ? (current + 1) % options.length :
                (current <= 0 ? options.length : current) - 1);
            }
          } else if (open && event.key === 'Escape') {
            event.preventDefault();
            onChange(billingCountry(selectedCode ?? '')?.name ?? '');
            close();
          } else if (open && event.key === 'Enter') {
            event.preventDefault();
            const country = options[highlight] ?? billingCountry(value);
            if (country) select(country);
          }
        }} />
      <span aria-hidden="true" className={styles.countryChevron} />
      {open && <div className="absolute inset-x-0 top-full z-20 mt-1 overflow-hidden rounded-xl border border-border-subtle bg-white shadow-lg">
        <ul ref={list} id={listId} role="listbox" aria-label="Países" className="max-h-56 overflow-y-auto overscroll-contain">
          {options.map((country, index) => <li key={country.code} role="presentation">
            <button id={`${listId}-${country.code}`} type="button" role="option" tabIndex={-1} aria-selected={index === highlight}
              onMouseDown={(event) => event.preventDefault()} onClick={() => select(country)}
              className={`w-full px-3 py-2 text-left text-sm text-brand-navy hover:bg-slate-100 ${index === highlight ? 'bg-slate-100' : ''}`}>
              {country.name}
            </button>
          </li>)}
        </ul>
        {!options.length && <p role="status" className="px-3 py-2 text-sm text-text-secondary">No hay países que coincidan.</p>}
      </div>}
    </div>
  </div>;
}
