'use client';

import { useState } from 'react';
import LocationSearchField from '@/components/ui/LocationSearchField';
import { billingCountry, billingRegions, chileBillingLocation } from '@/lib/billing-address';
import type { LocationSuggestion } from '@/lib/geoapify';
import type { BillingDetails } from './BillingDetailsFields';
import BillingCountryField from './BillingCountryField';
import styles from './BillingWorkspace.module.css';

export default function CheckoutBillingDetails({ details, name, email, searchEnabled, required = true }: {
  details: BillingDetails | null;
  name: string | null;
  email: string | null;
  searchEnabled: boolean;
  required?: boolean;
}) {
  const originalCountry = details?.country || 'Chile';
  const [country, setCountry] = useState(billingCountry(originalCountry)?.name ?? originalCountry);
  const [location, setLocation] = useState(() => {
    const code = billingCountry(originalCountry)?.code;
    return code === 'CL' ? { code, ...chileBillingLocation(details?.region ?? '', details?.city ?? '') }
      : { code, region: details?.region ?? '', city: details?.city ?? '' };
  });
  const region = billingRegions.find(({ name }) => name === location.region);

  function selectAddress(suggestion: LocationSuggestion) {
    const found = suggestion.countryCode && billingCountry(suggestion.countryCode);
    if (!found) return;
    setCountry(found.name);
    if (found.code === 'CL') {
      setLocation({ code: 'CL', ...chileBillingLocation(suggestion.region ?? '',
        suggestion.municipality ?? '', suggestion.district ?? '', suggestion.city ?? '') });
    } else {
      setLocation({ code: found.code, region: suggestion.region ?? '', city: suggestion.city ?? suggestion.municipality ?? '' });
    }
  }

  return <div className="grid gap-4 sm:grid-cols-2">
    <label className={styles.label + ' sm:col-span-2'}>Nombre de facturación
      <input className={styles.field} name="billingName" autoComplete="billing name" defaultValue={details?.name ?? name ?? ''} maxLength={120} required={required} />
    </label>
    <BillingCountryField value={country} selectedCode={location.code} required={required} onChange={setCountry} onSelect={(next) => {
      setCountry(next.name);
      if (location.code !== next.code) setLocation({ code: next.code, region: '', city: '' });
    }} />
    <div className="sm:col-span-2">
      <LocationSearchField name="billingAddress" label="Dirección" labelClassName={`${styles.label} mb-1.5`}
        className={styles.field} defaultValue={details?.address ?? ''} searchEnabled={searchEnabled}
        searchUrl="/api/perfil/direcciones" placeholder="Calle y número" maxLength={200} required={required}
        getOptionValue={(suggestion) => suggestion.address ?? suggestion.label} onSelect={selectAddress} />
    </div>
    <label className={styles.label}>Región
      {location.code === 'CL' ? <select className={styles.field} name="billingRegion" required={required} value={location.region}
        onChange={(event) => setLocation({ ...location, region: event.target.value, city: '' })}>
        <option value="">Selecciona una región</option>
        {billingRegions.map((item) => <option key={item.name}>{item.name}</option>)}
      </select> : <input className={styles.field} name="billingRegion" autoComplete="billing address-level1" required={required} maxLength={100}
        value={location.region} onChange={(event) => setLocation({ ...location, region: event.target.value })} />}
    </label>
    <label className={styles.label}>{location.code === 'CL' ? 'Comuna' : 'Ciudad o localidad'}
      {location.code === 'CL' ? <select className={styles.field} name="billingCity" required={required} disabled={!region} value={location.city}
        onChange={(event) => setLocation({ ...location, city: event.target.value })}>
        <option value="">Selecciona una comuna</option>
        {region?.communes.map((name) => <option key={name}>{name}</option>)}
      </select> : <input className={styles.field} name="billingCity" autoComplete="billing address-level2" required={required} maxLength={100}
        value={location.city} onChange={(event) => setLocation({ ...location, city: event.target.value })} />}
    </label>
    <label className={styles.label + ' sm:col-span-2'}>Correo
      <input className={`${styles.field} ${styles.readonlyField}`} type="email" value={email ?? ''} readOnly />
    </label>
  </div>;
}
