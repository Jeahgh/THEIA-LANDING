'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import styles from './BillingWorkspace.module.css';

const historyHref = '/perfil/mensualidades#historial';

export default function PaymentResult(result: { outcome: 'confirmed' } | { outcome: 'failed'; backHref: string }) {
  const confirmed = result.outcome === 'confirmed';
  const router = useRouter();

  useEffect(() => {
    if (!confirmed) return;
    const timeout = window.setTimeout(() => router.replace(historyHref), 5000);
    return () => window.clearTimeout(timeout);
  }, [confirmed, router]);

  return <section aria-labelledby="payment-result" className={`${styles.accountCanvas} ${styles.paymentResult}`}>
    <div className="grid justify-items-center gap-6 text-center">
      <span aria-hidden="true" className={styles.paymentReceipt} data-outcome={result.outcome}>
        <span className={styles.paymentReceiptPaper}>
          <span className={styles.paymentReceiptMark} />
        </span>
      </span>
      <h1 id="payment-result" className="text-3xl font-bold text-brand-navy sm:text-4xl">
        {confirmed ? 'Pago confirmado' : 'Error en el pago'}
      </h1>
      {confirmed && <p className="sr-only">El historial de pagos se abrirá automáticamente en cinco segundos.</p>}
      <Link href={confirmed ? historyHref : result.backHref} replace={confirmed} className={styles.paymentResultLink}>
        {confirmed ? 'Ver historial de pagos' : 'Volver'}
      </Link>
    </div>
  </section>;
}
