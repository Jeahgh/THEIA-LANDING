import Link from 'next/link';
import styles from './BillingWorkspace.module.css';

const historyHref = '/perfil/mensualidades#historial';

export default function PaymentResult(result: { outcome: 'confirmed' } | { outcome: 'failed'; backHref: string }) {
  const confirmed = result.outcome === 'confirmed';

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
      <Link href={confirmed ? historyHref : result.backHref} replace={confirmed} className={styles.paymentResultLink}>
        {confirmed ? 'Ver historial de pagos' : 'Volver'}
      </Link>
    </div>
  </section>;
}
