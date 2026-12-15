'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { recoverMyAdditionalCard, recoverMyBillingCard } from '@/app/perfil/mensualidades/actions';
import ToastMessage from '@/components/ui/ToastMessage';
import { additionalCardNotice, renewalNotice } from '@/lib/billing-format';

export default function BillingStatusRefresh({ watching, recoveringCard, recoveringAdditionalCard }: {
  watching: boolean; recoveringCard: boolean; recoveringAdditionalCard: boolean;
}) {
  const router = useRouter();
  const [recovered, setRecovered] = useState('');
  const lastCheck = useRef(0);
  useEffect(() => {
    const canRecover = recoveringCard || recoveringAdditionalCard;
    if (!watching && !canRecover) return;
    let active = true;
    function refresh() {
      if (document.visibilityState !== 'visible') return;
      if (canRecover && Date.now() - lastCheck.current >= 5000) {
        lastCheck.current = Date.now();
        void Promise.all([
          recoveringCard && recoverMyBillingCard(),
          recoveringAdditionalCard && recoverMyAdditionalCard(),
        ]).then(([primary, additional]) => {
          if (!active) return;
          if (additional || primary) setRecovered(additional ? additionalCardNotice : renewalNotice.enabled);
          router.refresh();
        }).catch(() => {});
      } else if (watching) {
        router.refresh();
      }
    }
    if (canRecover) refresh();
    window.addEventListener('focus', refresh);
    window.addEventListener('pageshow', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
      window.removeEventListener('pageshow', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [recoveringCard, recoveringAdditionalCard, router, watching]);
  return recovered ? <ToastMessage message={recovered} duration={3500} tone="success" /> : null;
}
