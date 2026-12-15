import styles from '@/components/profile/BillingWorkspace.module.css';

export default function Loading() {
  return (
    <section aria-busy="true" className={styles.monthlyCanvas + ' min-h-screen px-5 pb-16 pt-28 sm:px-8 lg:pt-32'}>
      <span role="status" className="sr-only">Cargando información de pagos…</span>
      <div aria-hidden="true" className={styles.monthlyWorkspace + ' motion-safe:animate-pulse'}>
        <div className="mx-auto mb-6 h-9 w-64 max-w-full rounded bg-slate-200" />
        <div className="grid justify-items-center gap-4 border-b border-border-subtle py-10">
          <div className="h-5 w-56 max-w-full rounded bg-slate-200" />
          <div className="h-10 w-24 rounded-lg bg-slate-200" />
        </div>
        <div className="grid justify-items-center gap-2 py-6">
          <div className="h-4 w-44 rounded bg-slate-200" />
          <div className="h-4 w-36 rounded bg-slate-200" />
        </div>
      </div>
    </section>
  );
}
