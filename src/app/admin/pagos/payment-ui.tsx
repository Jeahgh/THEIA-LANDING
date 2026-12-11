import Link from 'next/link';
import type { ReactNode } from 'react';
import styles from '@/components/profile/BillingWorkspace.module.css';
import adminStyles from './AdminPayments.module.css';

export const pageSize = 20;
export const field = styles.field + ' !bg-transparent';
export const actionLink = 'inline-flex min-h-10 items-center font-semibold text-brand-blue hover:underline';
export const paymentWorkspace = 'mx-auto w-full max-w-6xl space-y-6';
export const paymentRow = adminStyles.row;
export const filterField = styles.label + ' flex-1 basis-36';

type Column = string | { label: string; href: string; order?: 'ascending' | 'descending' };

export function PaymentTable({ columns, children }: { columns: Column[]; children: ReactNode }) {
  return <div className={[adminStyles.table, styles.tableRegion, styles.plainTable].join(' ')}>
    <table role="table" className={styles.table}>
      <thead role="rowgroup"><tr role="row">{columns.map((column) => typeof column === 'string'
        ? <th role="columnheader" key={column} scope="col">{column}</th>
        : <th role="columnheader" key={column.label} scope="col" aria-sort={column.order}>
          <Link href={column.href} scroll={false} className="inline-flex items-center gap-1 hover:text-brand-blue">
            {column.label}<span aria-hidden="true" className={column.order ? 'text-brand-blue' : 'text-slate-400'}>{column.order === 'ascending' ? '↑' : column.order === 'descending' ? '↓' : '↕'}</span>
          </Link>
        </th>)}</tr></thead>
      <tbody role="rowgroup">{children}</tbody>
    </table>
  </div>;
}

export function PaymentRowLink({ href, children }: { href: string; children: ReactNode }) {
  return <Link href={href} scroll={false} prefetch={false} aria-haspopup="dialog" className={adminStyles.rowLink + ' flex min-w-0 items-center gap-2 wrap-anywhere'}>
    {children}
  </Link>;
}

export function ReceiptDownload({ id, description, reference, className }: { id: string; description: string; reference: string | null; className: string }) {
  return <a href={'/perfil/mensualidades/comprobantes/' + id} className={className}
    title={reference ? 'Descargar comprobante · Flow ' + reference : 'Descargar comprobante'} aria-label={'Descargar comprobante de ' + description}>
    <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3v12m-4-4 4 4 4-4M5 15v5h14v-5" />
    </svg>
  </a>;
}

export function currentPage(page: number, count: number) {
  return Math.min(page, Math.max(1, Math.ceil(count / pageSize)));
}

export function PaymentsPagination({ page, count, href }: { page: number; count: number; href: (page: number) => string }) {
  const pages = Math.ceil(count / pageSize);
  if (pages < 2) return null;
  return <nav aria-label="Paginación de pagos" className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 py-2 text-sm">
    {page > 1 ? <Link href={href(page - 1)} rel="prev" className={actionLink + ' justify-self-start'}>← Anterior</Link> : <span />}
    <span className="text-xs text-text-secondary">Página {page} de {pages}</span>
    {page < pages && <Link href={href(page + 1)} rel="next" className={actionLink + ' justify-self-end'}>Siguiente →</Link>}
  </nav>;
}

export function PaymentTotals({ items }: { items: { label: string; value: ReactNode }[] }) {
  return <dl className="flex flex-wrap justify-center gap-y-3 py-2 text-center">
    {items.map(({ label, value }) => <div key={label} className="min-w-24 flex-1 px-2 sm:px-4">
      <dt className="text-xs font-semibold text-text-secondary">{label}</dt>
      <dd className="mt-1 text-base font-bold tabular-nums text-brand-navy sm:text-xl">{value}</dd>
    </div>)}
  </dl>;
}
