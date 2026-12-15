'use client';

import type { ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import AdminModal from '@/components/admin/AdminModal';
import styles from './AthleteBillingModal.module.css';

const classNames = { dialog: styles.dialog, content: styles.content, header: styles.header, title: styles.name, close: styles.close };

export function AthleteBillingDialog({ name, closeHref, avatar, subtitle, children }: {
  name: string; closeHref: string; avatar: ReactNode; subtitle: ReactNode; children: ReactNode;
}) {
  const router = useRouter();
  return <AdminModal title={name} onClose={() => router.replace(closeHref, { scroll: false })} avatar={avatar} subtitle={subtitle}
    classNames={classNames}>
    {children}
  </AdminModal>;
}
