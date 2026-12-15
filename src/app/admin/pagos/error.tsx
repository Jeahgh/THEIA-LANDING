'use client';

import { useSearchParams } from 'next/navigation';
import { PaymentHeader } from './payment-header';
import { paymentWorkspace } from './payment-ui';

export default function PaymentsError() {
  const view = useSearchParams().get('vista');

  return <div className={paymentWorkspace}>
    <PaymentHeader view={view} reload />
  </div>;
}
