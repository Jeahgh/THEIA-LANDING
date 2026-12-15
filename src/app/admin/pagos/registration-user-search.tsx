'use client';

import { useEffect, useId, useRef, useState } from 'react';
import ProfileAvatar from '@/components/profile/ProfileAvatar';
import styles from '@/components/profile/BillingWorkspace.module.css';
import { formatBillingDate } from '@/lib/billing-format';
import { field } from './payment-ui';
import { findRegistrationUsers } from './subscription-actions';

export type RegistrationCandidate = Awaited<ReturnType<typeof findRegistrationUsers>>[number];

function userName(user: RegistrationCandidate) {
  return user.name || user.email || 'Usuario sin nombre';
}

export function RegistrationUserSearch({ selected, onSelect, disabled }: {
  selected: RegistrationCandidate | null; onSelect: (user: RegistrationCandidate | null) => void; disabled: boolean;
}) {
  const inputId = useId();
  const listId = inputId + '-suggestions';
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState('');
  const [focused, setFocused] = useState(false);
  const [highlighted, setHighlighted] = useState(-1);
  const [result, setResult] = useState<{ query: string; users: RegistrationCandidate[]; failed?: boolean } | null>(null);
  const query = value.trim();
  const searching = focused && query.length > 0 && !selected && !disabled;
  const current = result?.query === query ? result : null;
  const users = current?.users ?? [];
  const showSuggestions = searching && users.length > 0;

  useEffect(() => {
    if (!searching) return;
    let stale = false;
    const timer = window.setTimeout(async () => {
      try {
        const users = await findRegistrationUsers(query);
        if (!stale) setResult({ query, users });
      } catch {
        if (!stale) setResult({ query, users: [], failed: true });
      }
    }, 250);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [query, searching]);

  useEffect(() => {
    if (showSuggestions && highlighted >= 0) {
      document.getElementById(listId + '-' + highlighted)?.scrollIntoView({ block: 'nearest' });
    }
  }, [highlighted, listId, showSuggestions]);

  function choose(user: RegistrationCandidate) {
    input.current?.focus();
    onSelect(user);
    setValue(userName(user));
    setHighlighted(-1);
    setFocused(false);
  }

  return <div className="space-y-2" onBlur={(event) => {
    if (!event.currentTarget.contains(event.relatedTarget)) {
      setFocused(false);
      setHighlighted(-1);
    }
  }}>
    <label htmlFor={inputId} className={styles.label}>Buscar usuario</label>
    <input id={inputId} ref={input} className={field} role="combobox" aria-autocomplete="list" aria-expanded={showSuggestions}
      aria-controls={showSuggestions ? listId : undefined}
      aria-activedescendant={showSuggestions && users[highlighted] ? listId + '-' + highlighted : undefined}
      value={value} autoComplete="off" disabled={disabled} maxLength={120} placeholder="Nombre o correo"
      onFocus={() => setFocused(true)} onClick={() => setFocused(true)} onChange={(event) => {
        if (selected) onSelect(null);
        setValue(event.target.value);
        setHighlighted(-1);
        setFocused(true);
      }} onKeyDown={(event) => {
        if (event.key === 'Escape' && searching) {
          event.preventDefault();
          event.stopPropagation();
          setFocused(false);
          setHighlighted(-1);
        } else if (event.key === 'Enter' && !selected) {
          event.preventDefault();
          if (showSuggestions && users[highlighted]) choose(users[highlighted]);
        } else if (!selected && users.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
          event.preventDefault();
          setFocused(true);
          setHighlighted((index) => event.key === 'ArrowDown' ? (index + 1) % users.length : (index <= 0 ? users.length : index) - 1);
        }
      }} />
    {showSuggestions && <ul id={listId} role="listbox" aria-label="Usuarios sugeridos"
      className="max-h-48 divide-y divide-border-subtle overflow-y-auto overscroll-contain rounded-lg border border-border-subtle bg-white">
      {users.map((user, index) => <li key={user.id} role="presentation">
        <button id={listId + '-' + index} type="button" role="option" aria-selected={index === highlighted} tabIndex={-1}
          className="block w-full px-3 py-2 text-left text-sm text-brand-navy hover:bg-brand-blue-pale aria-selected:bg-brand-blue-pale"
          onMouseDown={(event) => event.preventDefault()} onClick={() => choose(user)}>
          <span className="block font-semibold wrap-anywhere">{userName(user)}</span>
          {user.email && user.name && <span className="block text-xs wrap-anywhere text-text-secondary">{user.email}</span>}
        </button>
      </li>)}
    </ul>}
    {searching && !showSuggestions && <p className="text-sm text-text-secondary" role="status">
      {!current ? 'Buscando usuarios…' : current.failed ? 'No se pudo completar la búsqueda.' : 'No hay usuarios activos sin plan que coincidan.'}
    </p>}
    {selected && <div role="status" className="flex items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3">
      <div aria-hidden="true" className="relative flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-emerald-100 font-bold text-emerald-800">
        <ProfileAvatar image={selected.image} name={userName(selected)} sizes="40px" />
      </div>
      <div className="min-w-0 space-y-0.5 wrap-anywhere">
        <p className="font-bold text-emerald-950">{userName(selected)}</p>
        {selected.email && selected.name && <p className="text-sm text-emerald-900">{selected.email}</p>}
        <p className="text-xs text-emerald-800">Se unió el {formatBillingDate(selected.joinedOn)}</p>
      </div>
    </div>}
  </div>;
}
