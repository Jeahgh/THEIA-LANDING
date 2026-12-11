import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { Prisma } from '@/generated/prisma';
import BillingStatusRefresh from '@/components/profile/BillingStatusRefresh';
import BillingSubmit from '@/components/profile/BillingSubmit';
import PaymentResult from '@/components/profile/PaymentResult';
import styles from '@/components/profile/BillingWorkspace.module.css';
import ToastMessage from '@/components/ui/ToastMessage';
import { requireActiveUser } from '@/lib/authz';
import { checkoutResultPath, checkoutServicePeriod } from '@/lib/billing-checkout';
import { prisma } from '@/lib/prisma';
import { catalogueAnnualPrice, getFlowEnvironment, isFlowConfigured } from '@/lib/flow';
import { additionalCardNotice, billingToday, billingVatBasisPoints, canReplaceExpiredSubscription, formatBillingDate, formatBillingMonth, formatClp, isBillingCycle, renewalNotice, subscriptionLabel } from '@/lib/billing-format';
import { PRIVATE_ROBOTS } from '@/lib/seo';
import { cancelMyPlanChange, confirmMyPlanChange, payMyOverduePlan, startMySubscription } from './actions';
import { BillingDetailsEditor } from './billing-dialog';
import { PaymentCardMenu } from './payment-card-menu';
import { CardRegistration, cardRegistrationTerms, PaymentCard } from './payment-method-controls';
import PlanCheckout from './plan-checkout';
import PlanManagementMenu from './plan-management-menu';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Mis mensualidades', robots: PRIVATE_ROBOTS };

const invoicesPerPage = 5;
const transactionOrder: Prisma.BillingInvoiceOrderByWithRelationInput[] = [
  { paidAt: { sort: 'desc', nulls: 'last' } }, { periodStart: 'desc' }, { createdAt: 'desc' }, { id: 'desc' },
];

function transactionDate(invoice: { paidAt: Date | null; periodStart: Date; paymentMethod: string | null }) {
  if (!invoice.paidAt) return formatBillingDate(invoice.periodStart);
  const localDate = invoice.paymentMethod === 'MANUAL_TRANSFER' || invoice.paymentMethod === 'OUTSIDE_FLOW';
  return formatBillingDate(localDate ? invoice.paidAt : billingToday(invoice.paidAt));
}

export default async function MonthlyPaymentsPage({ searchParams }: {
  searchParams: Promise<{ plan?: string | string[]; cycle?: string | string[]; payment?: string; error?: string | string[]; notice?: string | string[]; pagina?: string | string[] }>;
}) {
  const params = await searchParams;
  const selected = typeof params.plan === 'string' ? params.plan : '';
  const checkoutQuery = selected ? new URLSearchParams({ plan: selected, ...(isBillingCycle(params.cycle) && { cycle: params.cycle }) }) : null;
  const user = await requireActiveUser('/perfil/mensualidades' + (checkoutQuery ? '?' + checkoutQuery.toString() : ''));
  const environment = getFlowEnvironment();
  const previousError = params.error === 'No pudimos completar la operación. Inténtalo nuevamente en unos minutos.';
  if (selected && (params.payment === 'failed' || previousError)) {
    const cycle = isBillingCycle(params.cycle) ? params.cycle : undefined;
    const paid = await prisma.billingCheckout.findFirst({ where: {
      userId: user.id, environment, status: 'PAID', ...(cycle && { billingCycle: cycle }),
      OR: [{ planId: selected }, { plan: { slug: selected } }],
      subscription: { closedAt: null, paidUntil: { gte: new Date(billingToday() + 'T00:00:00Z') } },
    }, select: { id: true } });
    if (paid) redirect(checkoutResultPath(paid.id));
    const query = new URLSearchParams({ plan: selected, ...(cycle && { cycle }) });
    return <PaymentResult outcome="failed" backHref={'/perfil/mensualidades?' + query.toString()} />;
  }
  const configured = isFlowConfigured();
  const invoiceScope = { subscription: { userId: user.id }, environment };
  const paidInvoices = { ...invoiceScope, status: 'PAID' as const };
  const [subscription, invoiceCount, plan, details] = await Promise.all([
    prisma.billingSubscription.findFirst({
      where: { userId: user.id, environment }, orderBy: { createdAt: 'desc' },
      include: { plan: { select: { slug: true, isActive: true, currency: true, price: true } } },
    }),
    selected ? 0 : prisma.billingInvoice.count({ where: paidInvoices }),
    selected ? prisma.plan.findFirst({
      where: { isActive: true, currency: 'CLP', price: { gte: 350 }, OR: [{ slug: selected }, { id: selected }] },
      select: { id: true, name: true, price: true, modality: true, annualPrice: true },
    }) : null,
    prisma.billingProfile.findUnique({
      where: { userId: user.id }, select: { name: true, address: true, city: true, region: true, country: true },
    }),
  ]);
  const historyPages = Math.max(1, Math.ceil(invoiceCount / invoicesPerPage));
  const requestedPage = typeof params.pagina === 'string' ? Number(params.pagina) : 1;
  const historyPage = Number.isSafeInteger(requestedPage) ? Math.max(1, Math.min(requestedPage, historyPages)) : 1;
  const historyHref = (page: number) => '/perfil/mensualidades?pagina=' + page + '#historial';
  const state = subscriptionLabel(subscription);
  const isCurrent = state === 'Activa' || state === 'Finaliza al vencer';
  const needsRenewal = state === 'Pendiente de renovación';
  const formerPlan = state === 'Cancelada' && Boolean(subscription?.paidUntil || subscription?.startedOn);
  const canReactivate = configured && state === 'Cancelada';
  const previousPlan = subscription?.plan;
  const restartHref = subscription && previousPlan?.isActive && previousPlan.currency === 'CLP' && previousPlan.price >= 350
    ? '/perfil/mensualidades?' + new URLSearchParams({ plan: previousPlan.slug, cycle: subscription.billingCycle }) : '/planes';
  const openSubscription = subscription && !subscription.closedAt ? subscription : null;
  const canChooseNew = configured && Boolean(openSubscription && canReplaceExpiredSubscription(openSubscription));
  const assigned = Boolean(openSubscription?.startedOn);
  const showPlan = isCurrent || assigned || needsRenewal || formerPlan;
  if (selected && (isCurrent || assigned && !canChooseNew)) redirect('/perfil/mensualidades');
  const canChange = isCurrent && openSubscription !== null && openSubscription.amount > 0 && !openSubscription.cancelAtPeriodEnd;
  const canChooseChange = canChange && configured && !subscription?.nextFlowPlanId && !subscription?.providerEndedAt;
  const canManage = (configured && (canChange || needsRenewal && openSubscription && !openSubscription.cancelAtPeriodEnd)) ||
    (isCurrent && openSubscription?.amount === 0);
  const showBilling = !selected && (showPlan || invoiceCount > 0);
  const [invoices, previousCards, pending, additionalCards, pendingCard] = await Promise.all([
    invoiceCount ? prisma.billingInvoice.findMany({
      where: paidInvoices,
      orderBy: transactionOrder,
      skip: (historyPage - 1) * invoicesPerPage,
      take: invoicesPerPage,
      select: { id: true, paidAt: true, periodStart: true, planName: true, amount: true, paymentMethod: true, reviewReason: true },
    }) : [],
    !selected && subscription ? prisma.billingSubscription.findMany({
      where: { userId: user.id, environment, id: { not: subscription.id }, cardLast4: { not: null } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, planName: true, cardBrand: true, cardLast4: true, autoRenew: true },
    }) : [],
    !selected && subscription && !subscription.closedAt ? prisma.billingInvoice.findMany({
      where: { ...invoiceScope, subscriptionId: subscription.id, status: 'PENDING', isObligation: true },
      orderBy: [{ periodStart: 'asc' }, { id: 'asc' }],
      select: { id: true, adminAdjustmentKind: true, periodStart: true, amount: true },
    }) : [],
    !selected && subscription ? prisma.billingPaymentMethod.findMany({
      where: { userId: user.id, environment, cardLast4: { not: null } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true, cardBrand: true, cardLast4: true },
    }) : [],
    !selected && configured ? prisma.billingPaymentMethod.findFirst({
      where: { userId: user.id, environment, registerToken: { not: null }, cardLast4: null }, select: { id: true },
    }) : null,
  ]);
  const billingAddress = [details?.address, details?.city, details?.region, details?.country].filter(Boolean).join(', ');
  const checkoutAction = configured && (!openSubscription || canChooseNew || !openSubscription.nextFlowPlanId) ? startMySubscription : undefined;
  const checkoutMessage = !configured ? 'La contratación en línea no está disponible por ahora.' :
    openSubscription?.nextFlowPlanId ? 'Tienes un cambio de plan en curso.' : 'Podrás contratar cuando termine el período vigente.';
  const checkoutSubscription = openSubscription?.paidUntil ? {
    planId: openSubscription.planId,
    amount: openSubscription.amount, cycle: openSubscription.billingCycle,
    canResume: !openSubscription.autoRenew && !openSubscription.cancelAtPeriodEnd && !openSubscription.providerEndedAt,
    canReplace: canChooseNew,
    providerEnded: Boolean(openSubscription.providerEndedAt),
  } : null;
  const error = typeof params.error === 'string' ? params.error : '';
  const notice = typeof params.notice === 'string' ? params.notice : '';
  const vatBps = billingVatBasisPoints(process.env.BILLING_PRICE_VAT_BPS, environment === 'sandbox');
  const today = billingToday();
  const upcomingRenewal = isCurrent && openSubscription?.paidUntil && !openSubscription.periodEnd && !openSubscription.cancelAtPeriodEnd &&
    !openSubscription.providerReplacementPending && openSubscription.providerStartDate &&
    openSubscription.providerStartDate.toISOString().slice(0, 10) > today ? openSubscription.providerStartDate : null;
  const firstPeriods = selected ? {
    monthlyEnd: formatBillingDate(checkoutServicePeriod(today, 'MONTHLY').end),
    annualEnd: formatBillingDate(checkoutServicePeriod(today, 'ANNUAL').end),
  } : null;
  const payable = configured && !subscription?.autoRenew && !subscription?.providerEndedAt ? pending.filter((invoice) => !invoice.adminAdjustmentKind) : [];
  const paymentHref = payable.length === 1 ? '/perfil/mensualidades/pagar/' + payable[0].id : null;
  const payFromCatalogue = needsRenewal && canChooseNew && openSubscription?.providerEndedAt && restartHref !== '/planes';
  const paymentLabel = needsRenewal ? 'Pagar plan' : 'Pagar';
  const paymentClass = needsRenewal ? styles.monthlyAction : styles.primaryLink;
  const paymentLink = paymentHref ? (
    <a href={paymentHref} target="_blank" rel="noopener noreferrer" className={paymentClass}>{paymentLabel} <span className="sr-only">(abre otra pestaña)</span></a>
  ) : payable.length > 1 ? (
    <details id="pago-del-plan">
      <summary className={paymentClass + ' cursor-pointer'}>{paymentLabel}</summary>
      <ul className="mt-2 space-y-2 text-sm">
        {payable.map((invoice) => <li key={invoice.id}>
          <a href={'/perfil/mensualidades/pagar/' + invoice.id} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand-blue hover:underline">
            {formatBillingMonth(invoice.periodStart)} · {formatClp(invoice.amount)} <span className="sr-only">(abre otra pestaña)</span>
          </a>
        </li>)}
      </ul>
    </details>
  ) : null;
  const renewalAction = formerPlan ? (
    canReactivate && restartHref !== '/planes'
      ? <Link href={restartHref} className={styles.monthlyAction}>Pagar plan</Link>
      : <Link href="/planes" className={styles.secondaryLink}>Ver planes</Link>
  ) : payFromCatalogue && !paymentLink ? (
    <Link href={restartHref} className={styles.monthlyAction}>Pagar plan</Link>
  ) : needsRenewal && openSubscription && configured && !openSubscription.providerEndedAt && !paymentLink ? (
    <form id="pago-del-plan" action={payMyOverduePlan}>
      <input type="hidden" name="subscriptionId" value={openSubscription.id} />
      <BillingSubmit className={styles.monthlyAction}>{openSubscription.autoRenew ? 'Consultar pago' : 'Pagar plan'}</BillingSubmit>
    </form>
  ) : null;
  const alertPaymentHref = paymentHref ?? (payFromCatalogue && !paymentLink ? restartHref : paymentLink || renewalAction ? '#pago-del-plan' : null);
  const emptyHistoryAlign = showPlan ? '' : ' text-center';
  const hasPaymentCards = Boolean(subscription?.cardLast4 || additionalCards.length || previousCards.length);
  const principalCard = Boolean(openSubscription && !openSubscription.providerEndedAt);
  const registration = canManage && openSubscription ? cardRegistrationTerms(openSubscription, configured) : null;
  const registerCard = registration && openSubscription ? <CardRegistration subscriptionId={openSubscription.id} terms={registration} /> : null;
  const addressSearchEnabled = Boolean(process.env.GEOAPIFY_API_KEY?.trim());

  return (
    <section id={selected ? undefined : 'gestion-del-plan'} className={(selected ? styles.accountCanvas : styles.monthlyCanvas) + ' min-h-screen px-5 pb-16 pt-28 sm:px-8 lg:pt-32'}>
      <div className={selected ? styles.profileWorkspace : styles.monthlyWorkspace}>
        {!selected && <h1 id="renovar" className={styles.profileTitle + ' scroll-mt-28 lg:scroll-mt-32'}>Mis mensualidades</h1>}
        {!selected && needsRenewal && <p role="status" className={styles.overdueNotice}>
          Tu suscripción está vencida. {alertPaymentHref && <a href={alertPaymentHref} className="font-bold underline underline-offset-2">Regularizar pago</a>}
        </p>}
        {error && <p role="alert" className="mb-6 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-800">{error.slice(0, 400)}</p>}
        {!error && notice && <ToastMessage key={notice} message={notice.slice(0, 400)} duration={3500}
          tone={notice === renewalNotice.enabled || notice === renewalNotice.disabled || notice === additionalCardNotice ? 'success' : 'info'} />}
        <BillingStatusRefresh watching={Boolean(configured && pending.length)}
          recoveringCard={Boolean(!selected && configured && openSubscription?.registerToken && !openSubscription.cancelAtPeriodEnd)}
          recoveringAdditionalCard={Boolean(pendingCard)} />

        {selected ? (
          <PlanCheckout key={selected + ':' + params.cycle} plan={plan} name={user.name} email={user.email} details={details}
            searchEnabled={addressSearchEnabled}
            subscription={checkoutSubscription} annualPrice={plan ? catalogueAnnualPrice(plan) : null}
            testAnnualPrice={environment === 'sandbox' && plan?.annualPrice === null} initialCycle={isBillingCycle(params.cycle) ? params.cycle : checkoutSubscription?.cycle ?? 'MONTHLY'}
            vatBps={vatBps}
            firstPeriods={firstPeriods}
            action={checkoutAction} message={checkoutAction ? undefined : checkoutMessage}
          />
        ) : <div className={styles.monthlyOverview}>
          {showPlan && subscription ? (
            <section aria-labelledby="current-plan" className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <h2 id="current-plan" className="text-lg font-bold wrap-anywhere text-brand-navy sm:text-xl">{subscription.planName}</h2>
                  <span className={styles.statusChip + ' ' + (needsRenewal || formerPlan ? styles.inactiveStatus : state === 'Activa' ? styles.positiveStatus : styles.neutralStatus)}>
                    {needsRenewal ? 'Vencido' : formerPlan ? 'Desactivado' : state === 'Activa' ? 'Activo' : state}
                  </span>
                </div>
                <p className="mt-1.5 text-lg leading-tight font-bold tabular-nums text-brand-navy sm:text-xl">
                  {formerPlan && <span className="block text-sm font-medium text-text-secondary">Última tarifa</span>}
                  {upcomingRenewal && <span className="block text-sm font-medium text-text-secondary">Próximo cobro el {formatBillingDate(upcomingRenewal)}</span>}
                  {formatClp(subscription.amount)} <span className="inline-block text-sm font-medium text-text-secondary">CLP {subscription.billingCycle === 'ANNUAL' ? 'al año' : 'al mes'}</span>
                </p>
                {subscription.paidUntil && <p className="mt-1.5 text-sm text-text-secondary">
                  {needsRenewal || formerPlan ? 'Venció el ' : state === 'Finaliza al vencer' ? 'Finaliza el ' : 'Vigente hasta el '}{formatBillingDate(subscription.paidUntil)}
                </p>}
              </div>
              {(paymentLink || renewalAction || canChooseChange || canChooseNew) && <div className="flex flex-wrap items-start gap-2">
                {paymentLink}
                {renewalAction}
                {canChooseChange && <Link href="/planes" className={styles.monthlyAction}>Cambiar plan</Link>}
                {canChooseNew && <Link href="/planes" className={styles.monthlyAction}>Ver otros planes</Link>}
              </div>}
            </section>
          ) : (
            <section aria-labelledby="subscription-heading" className="py-4 text-center sm:py-5">
              <h2 id="subscription-heading" className="text-lg font-bold text-brand-navy">Aún no tienes una suscripción activa.</h2>
              {canReactivate ? <div className="mt-5 flex flex-wrap justify-center gap-3">
                <Link href={restartHref} className={styles.primaryLink}>Reactivar suscripción</Link>
                {restartHref !== '/planes' && <Link href="/planes" className={styles.secondaryLink}>Ver otros planes</Link>}
              </div> : <Link href="/planes" className={styles.primaryLink + ' mt-5'}>Ver planes</Link>}
            </section>
          )}

          {isCurrent && subscription?.providerReplacementPending && <p className="text-sm text-text-secondary" role="status">
            Próximo importe por confirmar en Flow · {formatClp(subscription.nextAmount!)} CLP · {formatBillingDate(subscription.nextChangeDate)}
          </p>}
          {isCurrent && subscription?.nextFlowPlanId && !subscription.providerReplacementPending && <section>
            <h2 className="text-base font-bold text-brand-navy">{subscription.nextConfirmedAt ? 'Cambio de plan programado' : 'Propuesta de cambio de plan'}</h2>
            <p className="mt-2 font-bold text-brand-navy">{subscription.nextPlanName} · {formatClp(subscription.nextAmount!)} CLP {subscription.nextBillingCycle === 'ANNUAL' ? 'al año' : 'al mes'}</p>
            <p className="mt-2 text-sm text-text-secondary">Fecha prevista {formatBillingDate(subscription.nextChangeDate)} · Ajuste de {formatClp(Number(subscription.nextBalance))} CLP.</p>
            {!subscription.nextConfirmedAt && subscription.autoRenew && <p className="mt-2 text-sm text-text-secondary">Al confirmar, autorizas que las próximas renovaciones se cobren con tu tarjeta registrada al nuevo importe y frecuencia.</p>}
            {!subscription.nextConfirmedAt && Number(subscription.nextBalance) === 0 && <form action={confirmMyPlanChange} className="mt-3 space-y-2 text-sm">
              <input type="hidden" name="subscriptionId" value={subscription.id} />
              <label className="flex items-start gap-2">
                <input type="checkbox" name="terms" className="mt-1 accent-brand-blue" required />
                <span>Acepto los términos de THEIA y el nuevo importe.</span>
              </label>
              <a href="/documentos/bases-theia-2026-2027.pdf" target="_blank" rel="noopener noreferrer" className="font-semibold text-brand-blue underline underline-offset-2">Leer bases y condiciones <span className="sr-only">(abre otra pestaña)</span></a>
              <div><BillingSubmit disabled={!configured}>Confirmar cambio</BillingSubmit></div>
            </form>}
            <div className="mt-4 flex flex-wrap gap-3">
              {!subscription.nextConfirmedAt && Number(subscription.nextBalance) !== 0 && <Link href="/perfil/solicitudes?motivo=PLAN_CHANGE" className={styles.secondaryLink}>Solicitar revisión del cambio</Link>}
              <form action={cancelMyPlanChange}>
                <input type="hidden" name="subscriptionId" value={subscription.id} /><BillingSubmit secondary disabled={!configured}>Cancelar cambio</BillingSubmit>
              </form>
            </div>
          </section>}

          <section id="historial" aria-labelledby="transactions-title" className="scroll-mt-24">
            <h2 id="transactions-title" className={styles.sectionTitle + ' font-bold' + (invoices.length ? '' : emptyHistoryAlign)}>Historial de pagos</h2>
            {invoices.length ? (
              <div className={styles.transactionRegion + ' mt-3'}>
                <table role="table" aria-labelledby="transactions-title" className={styles.transactions}>
                  <thead role="rowgroup" className="sr-only"><tr role="row">
                    <th scope="col" role="columnheader">Plan</th>
                    <th scope="col" role="columnheader">Fecha</th>
                    <th scope="col" role="columnheader">Importe</th>
                    <th scope="col" role="columnheader">Estado</th>
                    <th scope="col" role="columnheader">Comprobante</th>
                  </tr></thead>
                  <tbody role="rowgroup">
                    {invoices.map((invoice) => <tr key={invoice.id} role="row">
                      <td role="cell" className="font-semibold text-brand-navy">{invoice.planName}</td>
                      <td role="cell" className="tabular-nums text-text-secondary">{transactionDate(invoice)}</td>
                      <td role="cell" className="font-semibold tabular-nums text-brand-navy">{formatClp(invoice.amount)} <span className="text-xs font-medium text-text-secondary">CLP</span></td>
                      <td role="cell"><span className={styles.statusChip + ' ' + (invoice.reviewReason ? styles.reviewStatus : styles.positiveStatus)}>
                        {invoice.reviewReason ? 'En revisión' : 'Pagada'}
                      </span></td>
                      <td role="cell">
                        <a href={'/perfil/mensualidades/comprobantes/' + invoice.id} className={styles.iconAction}
                          title="Descargar comprobante" aria-label={`Descargar comprobante de ${invoice.planName} del ${transactionDate(invoice)}`}>
                          <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M12 3v12m-4-4 4 4 4-4M5 15v5h14v-5" />
                          </svg>
                        </a>
                      </td>
                    </tr>)}
                  </tbody>
                </table>
              </div>
            ) : <p className={'mt-2 text-sm text-text-secondary' + emptyHistoryAlign}>Aún no tienes pagos registrados.</p>}
            {historyPages > 1 && (
              <nav aria-label="Paginación del historial" className="mt-3 grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-sm">
                {historyPage > 1 ? <Link href={historyHref(historyPage - 1)} rel="prev" className="flex min-h-11 items-center justify-self-start font-semibold text-brand-blue hover:underline">← Anterior</Link> : <span />}
                <span aria-current="page" className="text-xs tabular-nums text-text-secondary">Página {historyPage} de {historyPages}</span>
                {historyPage < historyPages ? <Link href={historyHref(historyPage + 1)} rel="next" className="flex min-h-11 items-center justify-self-end font-semibold text-brand-blue hover:underline">Siguiente →</Link> : <span />}
              </nav>
            )}
          </section>

          {showBilling && <section aria-labelledby="billing-title">
            <div className="flex items-center gap-1">
              <h2 id="billing-title" className={styles.sectionTitle + ' font-bold'}>Información de facturación</h2>
              <BillingDetailsEditor details={details} name={user.name} email={user.email} searchEnabled={addressSearchEnabled} />
            </div>
            <dl className="mt-1 grid grid-cols-[minmax(5.5rem,auto)_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm sm:grid-cols-[9rem_minmax(0,1fr)]">
              <dt className="text-text-secondary">Nombre</dt>
              <dd className="font-medium wrap-anywhere text-brand-navy">{details?.name || user.name || 'Sin nombre registrado'}</dd>
              <dt className="text-text-secondary">Correo</dt>
              <dd className="font-medium wrap-anywhere text-brand-navy">{user.email || 'Sin correo registrado'}</dd>
              <dt className="text-text-secondary">Dirección</dt>
              <dd className="font-medium wrap-anywhere text-brand-navy">{billingAddress || 'Sin dirección registrada'}</dd>
            </dl>
          </section>}

          {subscription && <section id="medios-de-pago" aria-labelledby="payment-methods-title" className="scroll-mt-28">
            <div className="mb-2 flex items-center gap-1">
              <h2 id="payment-methods-title" className={styles.sectionTitle + ' font-bold'}>Medios de pago</h2>
              {hasPaymentCards && (registerCard ?? (
                <button type="button" disabled aria-label="Agregar medio de pago" title="Disponible con un plan vigente"
                  className={styles.iconAction + ' opacity-40'} style={{ cursor: 'not-allowed' }}>+</button>
              ))}
            </div>
            {(subscription.cardLast4 || !hasPaymentCards) && <div className="flex min-h-11 items-center justify-between gap-3">
              <PaymentCard brand={subscription.cardBrand} last4={subscription.cardLast4} principal={principalCard} />
              {subscription.cardLast4 ? configured && <PaymentCardMenu subscriptionId={subscription.id}
                autoRenew={subscription.autoRenew} principal={principalCard} /> : registerCard}
            </div>}
            {additionalCards.map((card) => <div key={card.id} className="flex min-h-11 items-center justify-between gap-3">
              <PaymentCard brand={card.cardBrand} last4={card.cardLast4} />
              {configured && <PaymentCardMenu subscriptionId={card.id} autoRenew={false} />}
            </div>)}
            {previousCards.map((card) => <div key={card.id} className="mt-2 flex items-center justify-between gap-3">
              <div>
                <PaymentCard brand={card.cardBrand} last4={card.cardLast4} />
                <p className="mt-1 text-xs text-text-secondary">{card.planName}</p>
              </div>
              {configured && <PaymentCardMenu subscriptionId={card.id} autoRenew={card.autoRenew} />}
            </div>)}
          </section>}

          {canManage && subscription && <section aria-labelledby="plan-management-title" className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4">
            <div className="min-w-0">
              <h2 id="plan-management-title" className={styles.sectionTitle + ' font-bold'}>Gestión del plan</h2>
              <p className="mt-1.5 text-sm text-text-secondary">Desde aquí puedes cancelar tu plan, solicitar una pausa o gestionar la renovación automática.</p>
            </div>
            <PlanManagementMenu key={`${subscription.id}:${subscription.autoRenew}:${error}`} subscriptionId={subscription.id}
              accessUntil={subscription.paidUntil ? formatBillingDate(subscription.paidUntil) : null} autoRenew={subscription.autoRenew}
              hasCard={Boolean(subscription.cardLast4)} registration={registration} />
          </section>}
        </div>}
      </div>
    </section>
  );
}
