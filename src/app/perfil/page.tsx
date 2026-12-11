import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { requireActiveUser } from '@/lib/authz';
import { prisma } from '@/lib/prisma';
import PasswordResetButton from '@/components/profile/PasswordResetButton';
import AvatarUpload from '@/components/profile/AvatarUpload';
import BillingDetailsFields from '@/components/profile/BillingDetailsFields';
import BillingSubmit from '@/components/profile/BillingSubmit';
import ToastMessage from '@/components/ui/ToastMessage';
import { updateProfile } from './actions';
import { updateBillingDetails } from './mensualidades/actions';
import { PRIVATE_ROBOTS } from '@/lib/seo';
import styles from '@/components/profile/BillingWorkspace.module.css';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Mi perfil',
  robots: PRIVATE_ROBOTS,
};

export default async function ProfilePage({
  searchParams,
}: {
  searchParams: Promise<{ updated?: string; error?: string; facturacion?: string }>;
}) {
  const currentUser = await requireActiveUser('/perfil');

  const [params, user] = await Promise.all([
    searchParams,
    prisma.user.findUnique({
      where: { id: currentUser.id },
      select: {
        name: true,
        email: true,
        image: true,
        phone: true,
        createdAt: true,
        billingProfile: { select: { name: true, address: true, city: true, region: true, country: true } },
      },
    }),
  ]);

  if (!user) redirect('/login');

  let toast: { message: string; tone?: 'success' | 'error' | 'info' } | null = null;

  if (params.facturacion === 'guardada') {
    toast = { message: 'Datos de facturación guardados.' };
  } else if (params.facturacion === 'error') {
    toast = { message: 'Revisa los datos de facturación e inténtalo nuevamente.', tone: 'error' };
  } else if (params.updated) {
    toast = { message: 'Perfil actualizado.' };
  } else if (params.error) {
    toast = { message: 'Revisa los datos ingresados.', tone: 'error' };
  }

  return (
    <section className={styles.accountCanvas + ' min-h-screen px-5 pb-16 pt-28 sm:px-8 lg:pt-32'}>
      {toast && <ToastMessage message={toast.message} tone={toast.tone} />}
      <div className={styles.profileWorkspace}>
        <h1 className={styles.profileTitle}>Mi perfil</h1>

        <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-[0.9fr_1.1fr]">
          <div className={styles.surface + ' h-fit p-6'}>
            <AvatarUpload image={user.image} name={user.name} />

            <div className="mt-8 border-t border-border-subtle pt-6">
              <dl className="space-y-4 text-sm">
                <div className="flex justify-between gap-4">
                  <dt className="text-text-muted">Email</dt>
                  <dd className="min-w-0 break-all text-right font-semibold text-text-primary">{user.email}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-text-muted">Miembro desde</dt>
                  <dd className="font-semibold text-text-primary">{user.createdAt.toLocaleDateString('es-CL')}</dd>
                </div>
              </dl>
            </div>
          </div>

          <div className={styles.surface + ' p-6 sm:p-8'}>
            <form action={updateProfile}>
              <h2 className="text-2xl font-bold text-text-primary">Datos personales</h2>
              <div className="mt-6 grid grid-cols-1 gap-5 sm:grid-cols-2">
                <div>
                  <label htmlFor="name" className="mb-1 block text-sm font-semibold text-text-primary">Nombre</label>
                  <input id="name" name="name" defaultValue={user.name ?? ''} className="w-full rounded-xl border border-border-subtle px-4 py-3 outline-none focus:border-brand-blue focus:ring-2 focus:ring-brand-blue/15" required />
                </div>
                <div>
                  <label htmlFor="phone" className="mb-1 block text-sm font-semibold text-text-primary">Teléfono</label>
                  <input id="phone" name="phone" defaultValue={user.phone ?? ''} className="w-full rounded-xl border border-border-subtle px-4 py-3 outline-none focus:border-brand-blue focus:ring-2 focus:ring-brand-blue/15" placeholder="+56 9..." />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="email" className="mb-1 block text-sm font-semibold text-text-primary">Email</label>
                  <input id="email" value={user.email ?? ''} className="w-full rounded-xl border border-border-subtle bg-gray-50 px-4 py-3 text-text-muted" disabled />
                </div>
              </div>

              <div className="mt-6 flex items-stretch justify-end gap-2 sm:gap-3">
                <PasswordResetButton />
                <button type="submit" className={`${styles.profileAction} ${styles.saveProfileAction}`}>Guardar datos</button>
              </div>
            </form>
          </div>
        </div>
        <section id="facturacion" className="mt-8 scroll-mt-24 border-t border-border-subtle pt-6 sm:mt-10" aria-labelledby="billing-profile-title">
          <h2 id="billing-profile-title" className="text-xl font-bold text-brand-navy">Datos de facturación</h2>
          {user.email && <p className="my-3 break-words text-sm text-text-secondary">Correo de facturación · {user.email}</p>}
          <form action={updateBillingDetails} className="mt-4 max-w-2xl space-y-4">
            <BillingDetailsFields details={user.billingProfile} name={user.name} />
            <div className="flex justify-end"><BillingSubmit tone="green">Guardar datos de facturación</BillingSubmit></div>
          </form>
        </section>
      </div>
    </section>
  );
}
