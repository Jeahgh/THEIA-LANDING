import styles from './BillingWorkspace.module.css';

export type BillingDetails = { name: string | null; address: string | null; city: string | null; region: string | null; country: string | null };

export default function BillingDetailsFields({ details, name }: { details: BillingDetails | null; name: string | null }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <label className={styles.label + ' sm:col-span-2'}>Nombre de facturación
        <input className={styles.field} name="billingName" autoComplete="billing name" defaultValue={details?.name ?? name ?? ''} maxLength={120} />
      </label>
      <label className={styles.label + ' sm:col-span-2'}>Dirección
        <input className={styles.field} name="billingAddress" autoComplete="billing address-line1" defaultValue={details?.address ?? ''} maxLength={200} />
      </label>
      <label className={styles.label}>Ciudad o comuna
        <input className={styles.field} name="billingCity" autoComplete="billing address-level2" defaultValue={details?.city ?? ''} maxLength={100} />
      </label>
      <label className={styles.label}>Región
        <input className={styles.field} name="billingRegion" autoComplete="billing address-level1" defaultValue={details?.region ?? ''} maxLength={100} />
      </label>
      <label className={styles.label}>País
        <input className={styles.field} name="billingCountry" autoComplete="billing country-name" defaultValue={details?.country ?? 'Chile'} maxLength={100} />
      </label>
    </div>
  );
}
