import TimedStatusMessage from '@/components/admin/TimedStatusMessage';

const messages = new Map([
  ['reply', 'Respuesta guardada.'],
  ['subscription', 'Suscripción actualizada.'],
  ['agreement', 'Acuerdo registrado.'],
  ['review', 'Revisión registrada.'],
  ['enrolled', 'Suscripción registrada.'],
  ['enrolled-email', 'Suscripción registrada y enlace de pago enviado.'],
  ['reactivated', 'Reactivación registrada. Si corresponde un cobro, queda pendiente hasta que el atleta pague.'],
  ['reactivated-email', 'Reactivación registrada y enlace de pago enviado.'],
  ['payment-link-pending', 'La suscripción quedó registrada. El cobro sigue pendiente de preparación en Flow.'],
  ['payment-link-and-email-pending', 'El cobro quedó registrado y sigue pendiente de preparación en Flow. Puedes reintentar el envío desde la ficha.'],
  ['payment-email-pending', 'El cobro quedó registrado. Puedes volver a enviar el enlace desde la ficha.'],
  ['payment-added-email', 'El cobro quedó registrado y se envió el enlace de pago.'],
  ['payment-corrected-email', 'El cobro anterior se anuló y se envió el enlace con el importe actualizado.'],
  ['terms-update', 'Condiciones actualizadas.'],
  ['terms-renewal-updated', 'Cambio actualizado.'],
  ['terms-scheduled', 'Cambio programado.'],
  ['terms-provider-pending', 'La tarifa quedó solicitada. Flow aún está confirmando el próximo cobro.'],
  ['terms-approval', 'Propuesta guardada. El atleta debe autorizar el cambio desde Mis mensualidades.'],
  ['ended', 'Suscripción dada de baja.'],
]);
const errors = new Map([
  ['request-input', 'Revisa los datos y la confirmación antes de continuar.'],
  ['request-closed', 'La solicitud ya fue revisada o no está disponible.'],
  ['request-save', 'No se pudo guardar la resolución. Inténtalo nuevamente.'],
  ['try-later', 'Espera unos minutos antes de volver a intentarlo.'],
  ['subscription', 'No se pudo actualizar la suscripción. Inténtalo nuevamente.'],
  ['agreement', 'Revisa las fechas, el importe y los datos del acuerdo.'],
  ['review', 'La operación ya fue revisada o no está disponible.'],
]);

export function PaymentFeedback({ error, saved }: { error: string; saved: string }) {
  const message = messages.get(saved);
  const alert = errors.get(error);
  if (alert) return <p role="alert" className="text-sm font-semibold text-red-700">{alert}</p>;
  if (message) return <TimedStatusMessage key={message} message={message} />;
  return null;
}
