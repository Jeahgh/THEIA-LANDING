import type { Metadata } from 'next';
import { requireBillingManager } from '@/lib/authz';
import AdminSidebar from '@/components/admin/AdminSidebar';
import styles from '@/components/profile/BillingWorkspace.module.css';
import { PRIVATE_ROBOTS } from '@/lib/seo';

export const metadata: Metadata = {
  title: { default: 'Administración', template: 'Theia - Administración - %s' },
  robots: PRIVATE_ROBOTS,
};

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const user = await requireBillingManager('/admin');

  return (
    <section className={styles.accountCanvas + ' min-h-screen pt-16 lg:pt-20'}>
      <div className="flex min-h-[calc(100vh-4rem)] flex-col lg:min-h-[calc(100vh-5rem)] lg:flex-row">
        <AdminSidebar email={user.email} billingOnly={user.role === 'COACH'} />
        <div className="min-w-0 flex-1 px-4 py-5 sm:px-6 sm:py-7 lg:px-10 lg:py-8">{children}</div>
      </div>
    </section>
  );
}
