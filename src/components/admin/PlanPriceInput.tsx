'use client';

import type { ChangeEvent } from 'react';

function groupDigits(digits: string) {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

export default function PlanPriceInput({ defaultValue, name = 'price', id = 'plan-' + name, required = true, value, onValueChange,
  className = 'min-w-0 w-full rounded-r-lg px-4 py-3 text-text-primary outline-none placeholder:text-text-muted' }: {
  defaultValue?: number; name?: string | null; id?: string; required?: boolean;
  value?: string; onValueChange?: (digits: string) => void; className?: string;
}) {
  function formatPrice(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const rawValue = input.value;
    const cursor = input.selectionStart ?? rawValue.length;
    const digitsBeforeCursor = rawValue.slice(0, cursor).replace(/\D/g, '').length;
    const rawDigits = rawValue.replace(/\D/g, '');
    const digits = rawDigits.replace(/^0+(?=\d)/, '');
    const removedZeros = rawDigits.length - digits.length;

    input.value = groupDigits(digits);

    let position = 0;
    let digitCount = 0;
    while (position < input.value.length && digitCount < Math.max(0, digitsBeforeCursor - removedZeros)) {
      if (/\d/.test(input.value[position])) digitCount++;
      position++;
    }
    input.setSelectionRange(position, position);
    onValueChange?.(digits);
  }

  return (
    <input
      id={id}
      name={name ?? undefined}
      {...(value === undefined ? { defaultValue: defaultValue === undefined ? '' : groupDigits(String(defaultValue)) } : { value: groupDigits(value) })}
      onChange={formatPrice}
      inputMode="numeric"
      className={className}
      required={required}
    />
  );
}
