'use client';

import { useState, useTransition } from 'react';
import { requestProfilePasswordReset } from '@/app/perfil/actions';
import ToastMessage from '@/components/ui/ToastMessage';
import styles from './BillingWorkspace.module.css';

export default function PasswordResetButton() {
  const [pending, startTransition] = useTransition();
  const [notice, setNotice] = useState<{ message: string; tone?: 'success' | 'error' | 'info'; key: number } | null>(null);

  return (
    <>
      <button
        type="button"
        disabled={pending}
        onClick={() => startTransition(async () => {
          try {
            const result = await requestProfilePasswordReset();
            setNotice((previous) => ({ ...result, key: (previous?.key ?? 0) + 1 }));
          } catch {
            setNotice((previous) => ({ message: 'No pudimos completar la solicitud. Inténtalo nuevamente.', tone: 'error', key: (previous?.key ?? 0) + 1 }));
          }
        })}
        className={`${styles.profileAction} ${styles.passwordAction}`}
      >
        {pending ? 'Enviando correo...' : 'Cambiar contraseña'}
      </button>
      {notice && <ToastMessage key={notice.key} message={notice.message} tone={notice.tone} duration={3500} />}
    </>
  );
}
