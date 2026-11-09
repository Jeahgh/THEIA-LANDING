import type { Metadata } from 'next';
import Link from 'next/link';
import ProfileNavigation from '@/components/profile/ProfileNavigation';
import BillingSubmit from '@/components/profile/BillingSubmit';
import { requireActiveUser } from '@/lib/authz';
import { prisma } from '@/lib/prisma';
import { getFlowEnvironment, isFlowConfigured } from '@/lib/flow';
import { formatBillingDate, formatClp, invoiceLabel, invoiceTone, subscriptionLabel } from '@/lib/billing-format';
import { PRIVATE_ROBOTS } from '@/lib/seo';
import {
  startMySubscription, refreshMySubscription, enableAutoRenew, disableAutoRenew,
  cancelMySubscription, previewMyPlanChange, confirmMyPlanChange, cancelMyPlanChange,
} from './actions';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Mis mensualidades', robots: PRIVATE_ROBOTS };

export default async function MonthlyPaymentsPage({ searchParams }: {
  searchParams: Promise<{ plan?: string; error?: string; notice?: string }>;
}) {
  const user = await requireActiveUser('/perfil/mensualidades');
  const environment = getFlowEnvironment();
  const configured = isFlowConfigured();
  const [params, subscription, invoices, plans] = await Promise.all([
    searchParams,
    prisma.billingSubscription.findFirst({
      where: { userId: user.id, environment }, orderBy: { createdAt: 'desc' },
      include: { invoices: { orderBy: { periodStart: 'desc' }, take: 12 } },
    }),
    prisma.billingInvoice.findMany({
      where: { subscription: { userId: user.id }, environment },
      orderBy: [{ periodStart: 'desc' }, { createdAt: 'desc' }], take: 36,
    }),
    prisma.plan.findMany({
      where: { isActive: true, currency: 'CLP', price: { gte: 350 } },
      orderBy: [{ category: 'asc' }, { sortOrder: 'asc' }],
      include: { features: { orderBy: { sortOrder: 'asc' }, take: 3 } },
    }),
  ]);
  const label = subscriptionLabel(subscription);
  const active = label === 'Activa' || label === 'Finaliza al vencer';
  const canChange = configured && active && !subscription?.closedAt && !subscription?.cancelAtPeriodEnd;
  const canStart = !subscription || (Boolean(subscription.closedAt) && !active);
  const pendingInvoices = invoices.filter((invoice) => invoice.status === 'PENDING');
  const currentInvoice = subscription?.invoices[0];
  const message = params.error || params.notice;
  const authorizedAmount = subscription?.nextConfirmedAt ? subscription.nextAmount! : subscription?.amount ?? 0;

  return (
    <section className="theia-light-section min-h-screen px-4 pb-20 pt-28 sm:px-8 lg:px-12 lg:pt-32">
      <div className="mx-auto max-w-6xl">
        <h1 className="mb-7 text-center text-3xl font-bold text-text-primary sm:text-4xl">Mi perfil</h1>
        <ProfileNavigation active="billing" />
        {message && <p role={params.error ? 'alert' : 'status'} className={'mb-6 rounded-xl border px-5 py-4 text-sm ' +
          (params.error ? 'border-red-200 bg-red-50 text-red-700' : 'border-blue-200 bg-blue-50 text-blue-800')}>{message.slice(0, 400)}</p>}

        <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-brand-blue">Tu entrenamiento, al día</p>
            <h2 className="mt-2 text-2xl font-bold text-brand-navy sm:text-3xl">Mis mensualidades</h2>
            <p className="mt-2 text-sm text-text-secondary">Tu plan, tus próximos pagos y todos tus comprobantes en un solo lugar.</p>
          </div>
          {environment === 'sandbox' && <span className="rounded-full border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-bold text-amber-800">Entorno de pruebas · Flow</span>}
        </div>

        {!configured && <div className="mb-6 rounded-xl border border-blue-200 bg-blue-50 px-5 py-4 text-sm text-blue-900">
          Los pagos se están preparando. Puedes consultar los planes y sus precios. La contratación estará disponible al configurar la conexión con Flow.
        </div>}
        {params.plan && !plans.some((plan) => plan.slug === params.plan) && <p className="mb-6 rounded-xl border border-border-subtle bg-white p-5 text-sm text-text-secondary">
          El plan seleccionado requiere confirmar su disponibilidad o su precio. <Link href="/contacto" className="font-semibold text-brand-blue underline">Contactar al club</Link>
        </p>}

        <div className="grid gap-5 lg:grid-cols-[1.35fr_1fr]">
          <div className="rounded-2xl bg-brand-navy p-6 text-white shadow-lg shadow-brand-navy/10 sm:p-8">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-blue-200">Mi suscripción</p>
              <span className={'rounded-full px-3 py-1 text-xs font-bold ' + (active ? 'bg-emerald-400/15 text-emerald-200' : 'bg-white/10 text-white/80')}>{label}</span>
            </div>
            <h3 className="mt-6 break-words text-2xl font-bold text-white">{subscription?.planName ?? 'Elige tu próximo desafío'}</h3>
            <p className="mt-3 text-3xl font-bold">{subscription ? formatClp(subscription.amount) : 'Entrena con THEIA'}
              {subscription && <span className="ml-2 text-sm font-normal text-blue-100">CLP / mes</span>}
            </p>
            <p className="mt-4 text-sm leading-relaxed text-blue-100">
              {subscription ? 'Ciclo mensual desde tu contratación. Tu período se activa con el pago confirmado por Flow.' :
                'Selecciona un plan para contratar y gestionar tus mensualidades desde tu cuenta.'}
            </p>
            {subscription && <dl className="mt-6 grid grid-cols-2 gap-4 border-t border-white/15 pt-5 text-sm">
              <div><dt className="text-blue-200">Inicio del período</dt><dd className="mt-1 font-semibold">{formatBillingDate(currentInvoice?.periodStart ?? subscription.periodStart)}</dd></div>
              <div><dt className="text-blue-200">{active ? 'Pagado hasta' : 'Fin del período'}</dt><dd className="mt-1 font-semibold">{formatBillingDate(subscription.paidUntil ?? subscription.periodEnd)}</dd></div>
            </dl>}
            {canStart && <a href="#planes-disponibles" className="mt-7 inline-flex rounded-lg bg-white px-5 py-3 text-sm font-bold text-brand-navy">Explorar planes</a>}
          </div>

          <div className="flex flex-col rounded-2xl border border-border-subtle bg-white p-6 sm:p-8">
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-text-muted">Siguiente paso</p>
            <h3 className="mt-3 text-xl font-bold text-brand-navy">{pendingInvoices.length ? 'Tu mensualidad está disponible' : active ? 'Estás al día' : subscription ? 'Preparando tu mensualidad' : 'Todo empieza con un plan'}</h3>
            <p className="mt-3 text-sm leading-relaxed text-text-secondary">
              {pendingInvoices.length ? 'Abre el checkout de Flow para elegir tarjeta o transferencia, según los medios habilitados en la cuenta del club.' :
                active ? 'Consulta tus comprobantes y gestiona la renovación de tu plan desde aquí.' :
                  subscription ? 'Flow genera los períodos de tu suscripción. Actualiza el estado para consultar la primera mensualidad.' :
                    'El importe y el período aparecerán aquí cuando contrates tu plan.'}
            </p>
            {pendingInvoices[0] && <div className="my-5 flex items-end justify-between gap-3">
              <strong className="text-3xl text-brand-navy">{formatClp(pendingInvoices[0].amount)} <span className="text-xs font-medium">CLP</span></strong>
              <span className="text-xs text-text-secondary">Vence {formatBillingDate(pendingInvoices[0].dueDate)}</span>
            </div>}
            <div className="mt-auto flex flex-wrap gap-3 pt-5">
              {configured && pendingInvoices[0]?.checkoutUrl && <a href={'/perfil/mensualidades/pagar/' + pendingInvoices[0].id} target="_blank" rel="noopener noreferrer"
                className="inline-flex items-center rounded-lg bg-brand-blue px-5 py-3 text-sm font-bold text-white hover:bg-brand-blue-vivid">Pagar en Flow ↗</a>}
              {subscription && <form action={refreshMySubscription}>
                <input type="hidden" name="subscriptionId" value={subscription.id} />
                <BillingSubmit secondary disabled={!configured}>Actualizar estado</BillingSubmit>
              </form>}
            </div>
            {subscription?.lastSyncedAt && <p className="mt-4 text-xs text-text-muted">Última consulta {subscription.lastSyncedAt.toLocaleString('es-CL', { timeZone: 'America/Santiago' })}</p>}
          </div>
        </div>

        {subscription && !subscription.closedAt && <div className="mt-6 rounded-2xl border border-border-subtle bg-white p-6 sm:p-8">
          <div className="flex flex-wrap items-start justify-between gap-5">
            <div>
              <h3 className="text-lg font-bold text-brand-navy">Renovación y medio de pago</h3>
              <p className="mt-2 text-sm text-text-secondary">{subscription.autoRenew ?
                'Renovación automática con ' + subscription.cardBrand + ' terminada en ' + subscription.cardLast4 + '.' :
                'Pago mensual desde Flow. Puedes autorizar una tarjeta para los próximos cargos.'}</p>
            </div>
            {subscription.cancelAtPeriodEnd && <span className="rounded-full bg-slate-100 px-3 py-1.5 text-xs font-semibold">Finaliza al terminar el período</span>}
          </div>
          {!subscription.cancelAtPeriodEnd && <div className="mt-5">
            {subscription.autoRenew ? <form action={disableAutoRenew}>
              <input type="hidden" name="subscriptionId" value={subscription.id} />
              <BillingSubmit secondary disabled={!configured}>Desactivar cobro automático</BillingSubmit>
            </form> : <form action={enableAutoRenew} className="flex flex-col items-start gap-4">
              <input type="hidden" name="subscriptionId" value={subscription.id} />
              <input type="hidden" name="amount" value={authorizedAmount} />
              <label className="flex max-w-3xl gap-3 text-sm leading-relaxed text-text-secondary">
                <input type="checkbox" name="consent" required disabled={!active || !configured} className="mt-1 h-4 w-4 shrink-0 accent-blue-600" />
                Autorizo el cobro mensual de {formatClp(authorizedAmount)} CLP a la tarjeta que registraré en Flow, hasta cancelar la renovación.
              </label>
              <BillingSubmit disabled={!active || !configured}>Registrar tarjeta en Flow</BillingSubmit>
              {!active && <p className="text-xs text-text-muted">Disponible después de confirmar el pago de tu primer período.</p>}
            </form>}
          </div>}
          {!subscription.cancelAtPeriodEnd && <details className="mt-6 border-t border-border-subtle pt-4">
            <summary className="cursor-pointer text-sm font-semibold text-text-secondary">Cancelar suscripción</summary>
            <p className="my-3 max-w-2xl text-sm text-text-secondary">La cancelación detiene las próximas renovaciones al finalizar el período vigente.</p>
            <form action={cancelMySubscription}>
              <input type="hidden" name="subscriptionId" value={subscription.id} />
              <BillingSubmit secondary disabled={!configured}>Confirmar cancelación al vencimiento</BillingSubmit>
            </form>
          </details>}
        </div>}

        {subscription?.nextFlowPlanId && <div className="mt-6 rounded-2xl border border-blue-200 bg-blue-50 p-6">
          <p className="text-xs font-bold uppercase tracking-wider text-brand-blue">{subscription.nextConfirmedAt ? 'Cambio enviado a Flow' : 'Propuesta de cambio'}</p>
          <h3 className="mt-2 text-xl font-bold text-brand-navy">{subscription.nextPlanName} · {formatClp(subscription.nextAmount!)} CLP / mes</h3>
          <p className="mt-3 text-sm text-text-secondary">Aplicación calculada por Flow para el {formatBillingDate(subscription.nextChangeDate)}. Saldo de ajuste calculado por Flow {formatClp(Number(subscription.nextBalance))} CLP.</p>
          <p className="mt-2 text-xs text-text-secondary">Revisa el importe y la fecha antes de confirmar. El cálculo corresponde al ciclo vigente de Flow.</p>
          <div className="mt-5 flex flex-wrap gap-3">
            {!subscription.nextConfirmedAt && <form action={confirmMyPlanChange}>
              <input type="hidden" name="subscriptionId" value={subscription.id} /><BillingSubmit disabled={!configured}>Confirmar cambio de plan</BillingSubmit>
            </form>}
            <form action={cancelMyPlanChange}>
              <input type="hidden" name="subscriptionId" value={subscription.id} /><BillingSubmit secondary disabled={!configured}>Cancelar cambio</BillingSubmit>
            </form>
          </div>
        </div>}

        <div className="mt-10">
          <div className="mb-5 flex items-center justify-between gap-3">
            <h3 className="text-xl font-bold text-brand-navy">Historial de mensualidades</h3>
            <span className="text-xs text-text-muted">Importes en CLP</span>
          </div>
          {invoices.length ? <div className="overflow-x-auto rounded-2xl border border-border-subtle bg-white">
            <table className="w-full min-w-[650px] text-left text-sm">
              <thead className="border-b border-border-subtle bg-slate-50 text-xs uppercase tracking-wider text-text-secondary">
                <tr><th className="px-5 py-4">Período</th><th className="px-5 py-4">Plan</th><th className="px-5 py-4">Importe</th><th className="px-5 py-4">Estado</th><th className="px-5 py-4 text-right">Acción</th></tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {invoices.map((invoice) => <tr key={invoice.id}>
                  <td className="whitespace-nowrap px-5 py-5 text-text-secondary">{formatBillingDate(invoice.periodStart)}<span className="mt-1 block text-xs text-text-muted">al {formatBillingDate(invoice.periodEnd)}</span></td>
                  <td className="px-5 py-5 font-semibold text-brand-navy">{invoice.planName}</td>
                  <td className="whitespace-nowrap px-5 py-5 font-semibold">{formatClp(invoice.amount)}</td>
                  <td className="px-5 py-5"><span className={'rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ' + invoiceTone(invoice.status)}>{invoiceLabel(invoice.status, invoice.dueDate)}</span></td>
                  <td className="whitespace-nowrap px-5 py-5 text-right">
                    {invoice.status === 'PAID' ? <Link className="font-semibold text-brand-blue hover:underline" href={'/perfil/mensualidades/comprobantes/' + invoice.id}>Comprobante ↗</Link> :
                      configured && invoice.checkoutUrl && <a className="font-semibold text-brand-blue hover:underline" target="_blank" rel="noopener noreferrer" href={'/perfil/mensualidades/pagar/' + invoice.id}>Pagar ↗</a>}
                  </td>
                </tr>)}
              </tbody>
            </table>
          </div> : <div className="rounded-2xl border border-dashed border-border-blue bg-white/60 px-6 py-12 text-center">
            <p className="font-semibold text-brand-navy">Tus mensualidades aparecerán aquí</p>
            <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-text-secondary">Al contratar un plan podrás consultar cada período, su estado y el comprobante de tu pago.</p>
          </div>}
        </div>

        {(canStart || canChange) && <div id="planes-disponibles" className="mt-12 scroll-mt-28">
          <h3 className="text-xl font-bold text-brand-navy">{canStart ? 'Encuentra tu plan' : 'Cambiar de plan'}</h3>
          <p className="mt-2 text-sm text-text-secondary">{canStart ? 'Precios vigentes del catálogo. El período se confirma al contratar.' : 'Flow prepara una propuesta con la fecha y el ajuste para que puedas revisarla.'}</p>
          <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {plans.map((plan) => {
              const selected = params.plan === plan.slug;
              const same = subscription?.planId === plan.id && subscription.amount === plan.price;
              return <article key={plan.id} className={'flex flex-col rounded-2xl border bg-white p-6 ' + (selected ? 'border-brand-blue ring-2 ring-brand-blue/15' : 'border-border-subtle')}>
                <p className="text-xs font-bold uppercase tracking-widest text-brand-blue">{plan.category === 'RUNNING' ? 'Running' : 'Triatlón'} · {plan.modality}</p>
                <h4 className="mt-3 break-words text-xl font-bold text-brand-navy">{plan.name}</h4>
                <p className="mt-4 text-2xl font-bold">{formatClp(plan.price)} <span className="text-xs font-normal text-text-secondary">CLP / mes</span></p>
                <ul className="my-5 space-y-2 text-sm text-text-secondary">{plan.features.map((feature) => <li key={feature.id}>✓ {feature.text}</li>)}</ul>
                <form action={canStart ? startMySubscription : previewMyPlanChange} className="mt-auto pt-3">
                  <input type="hidden" name="planId" value={plan.id} /><input type="hidden" name="amount" value={plan.price} />
                  <input type="hidden" name="subscriptionId" value={subscription?.id ?? ''} />
                  <BillingSubmit disabled={!configured || (!canStart && (same || Boolean(subscription?.nextFlowPlanId)))}>
                    {canStart ? 'Contratar este plan' : same ? 'Tu plan actual' : 'Revisar cambio'}
                  </BillingSubmit>
                </form>
              </article>;
            })}
          </div>
          {!plans.length && <p className="mt-5 text-sm text-text-secondary">Los planes se publicarán próximamente.</p>}
        </div>}
      </div>
    </section>
  );
}
