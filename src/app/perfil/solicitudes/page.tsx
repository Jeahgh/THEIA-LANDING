import type { Metadata } from 'next';
import BillingSubmit from '@/components/profile/BillingSubmit';
import styles from '@/components/profile/BillingWorkspace.module.css';
import { requireActiveUser } from '@/lib/authz';
import { billingRequestPlanScope, requestLabels } from '@/lib/billing-requests';
import { getFlowEnvironment } from '@/lib/flow';
import { prisma } from '@/lib/prisma';
import { PRIVATE_ROBOTS } from '@/lib/seo';
import { createBillingRequest } from './actions';
import RequestList from './RequestList';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Solicitudes de pago', robots: PRIVATE_ROBOTS };

export default async function BillingRequestsPage({ searchParams }: {
  searchParams: Promise<{ sent?: string; error?: string; motivo?: string }>;
}) {
  const user = await requireActiveUser('/perfil/solicitudes');
  const environment = getFlowEnvironment();
  const [params, plan, requests] = await Promise.all([
    searchParams,
    prisma.billingSubscription.findFirst({
      where: billingRequestPlanScope(user.id, environment),
      select: { id: true },
    }),
    prisma.billingRequest.findMany({
      where: { userId: user.id, environment },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 50,
      select: { id: true, kind: true, status: true, detail: true, reply: true, createdAt: true },
    }),
  ]);
  const error = params.error === 'limite' ? 'Espera unos minutos antes de enviar otra solicitud.' :
    params.error === 'datos' ? 'Selecciona un motivo y escribe un mensaje de entre 10 y 1200 caracteres.' : '';

  return (
    <section className={styles.accountCanvas + ' min-h-screen px-5 pb-16 pt-28 sm:px-8 lg:pt-32'}>
      <div className={styles.profileWorkspace}>
        <h1 className={styles.profileTitle}>Solicitudes de pago</h1>
        <p className="mb-6 rounded-xl bg-emerald-50 px-4 py-3 text-center text-sm leading-relaxed text-text-secondary sm:px-6">
          La administración del club revisará tu solicitud sobre cobros, aplazamientos o cambios de plan. Podrás consultar su respuesta en esta página.
        </p>
        <div className="grid items-start gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)]">
          <form action={createBillingRequest} aria-labelledby="new-payment-request" aria-describedby={!plan ? 'payment-plan-required' : undefined}
            className={styles.surface + ' space-y-4 p-5 sm:p-6'}>
            <h2 id="new-payment-request" className="text-lg font-bold text-brand-navy">Nueva solicitud</h2>
            {params.sent && <p role="status" className="text-sm font-semibold text-emerald-800">Solicitud enviada.</p>}
            {error && <p role="alert" className="text-sm font-semibold text-red-800">{error}</p>}
            <fieldset disabled={!plan} className="min-w-0 space-y-4 disabled:opacity-60">
              <label className={styles.label}>Motivo
                <select name="kind" required defaultValue={params.motivo === 'PAUSE' ? 'PAUSE' : ''} className={styles.field}>
                  <option value="" disabled>Selecciona un motivo</option>
                  {Object.entries(requestLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                </select>
              </label>
              <label className={styles.label}>Mensaje
                <textarea name="detail" required minLength={10} maxLength={1200} rows={4} className={styles.field + ' resize-y'} />
              </label>
            </fieldset>
            {!plan && <p id="payment-plan-required" role={params.error === 'sin-plan' ? 'alert' : undefined}
              className="rounded-lg bg-amber-50 px-3 py-2.5 text-sm leading-relaxed text-amber-950">
              Necesitas tener un plan de pago asociado para enviar una solicitud.
            </p>}
            <div className="flex justify-end"><BillingSubmit tone="green" disabled={!plan}>Enviar solicitud</BillingSubmit></div>
          </form>

          <section aria-labelledby="payment-request-history" className="min-w-0 px-2 py-5 sm:px-4 sm:py-6">
            <h2 id="payment-request-history" className="text-center text-lg font-bold text-brand-navy">Historial de solicitudes</h2>
            {requests.length ? <RequestList requests={requests} /> :
              <p className="mt-3 text-center text-sm text-text-secondary">Aún no has enviado solicitudes de pago.</p>}
          </section>
        </div>
      </div>
    </section>
  );
}
