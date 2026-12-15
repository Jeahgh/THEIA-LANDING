import { createHash, randomBytes } from 'crypto';
// El proveedor Email de Auth.js no se usa. Un alias mantiene el transporte
// corregido de la app separado de su peer opcional de Nodemailer 7/8.
import nodemailer from 'nodemailer-smtp';

export function createVerificationToken() {
  return randomBytes(32).toString('hex');
}

export function hashVerificationToken(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

export function getEmailVerificationIdentifier(email: string) {
  return `email-verification:${email.toLowerCase().trim()}`;
}

export function getPasswordResetIdentifier(email: string) {
  return `password-reset:${email.toLowerCase().trim()}`;
}

export function getTrustedAppOrigin() {
  const configuredOrigin = process.env.AUTH_URL ?? process.env.NEXT_PUBLIC_APP_URL;

  if (configuredOrigin) {
    return configuredOrigin;
  }

  return process.env.NODE_ENV === 'production' ? null : 'http://localhost:3000';
}

type EmailPayload = {
  to: string;
  subject: string;
  html: string;
  text: string;
  logLabel: string;
  devUrl: string;
  replyTo?: string;
  attachments?: { filename: string; content: Buffer; contentType: 'application/pdf' }[];
};

function escapeEmailHtml(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function renderTheiaEmail({ title, paragraphs, buttonLabel, url, requestsUrl, note, details = [] }: {
  title: string; paragraphs: string[]; buttonLabel: string; url: string;
  requestsUrl?: string; note?: string; details?: string[][];
}) {
  const rows = details.map(([label, value]) => `<tr>
    <th scope="row" align="left" style="padding:7px 12px;font-weight:normal;color:#46566a">${escapeEmailHtml(label)}</th>
    <td style="padding:7px 12px;overflow-wrap:anywhere">${escapeEmailHtml(value)}</td>
  </tr>`).join('');
  return {
    subject: `THEIA: ${title}`,
    text: [title, '', ...paragraphs, '', ...details.map(([label, value]) => `${label} — ${value}`), '', buttonLabel, url,
      ...(note ? ['', note] : []),
      ...(requestsUrl ? ['', 'Si necesitas ayuda, puedes enviar una solicitud desde tu perfil.', requestsUrl] : []),
      '', 'Saludos,', 'Equipo THEIA'].join('\n'),
    html: `<div lang="es" style="padding:28px 14px;font-family:Arial,sans-serif;line-height:1.55;color:#14283f">
      <table role="presentation" width="100%" align="center" cellpadding="0" cellspacing="0" style="max-width:560px"><tr><td style="padding:12px 8px">
        <p style="margin:0;font-size:27px;font-weight:bold;letter-spacing:2px">THEIA</p>
        <p style="margin:0 0 28px;font-size:11px;font-weight:bold;letter-spacing:1.5px;color:#46566a">TRIATHLON PERFORMANCE</p>
        <h1 style="margin:0 0 16px;font-size:23px;line-height:1.25">${escapeEmailHtml(title)}</h1>
        ${paragraphs.map((paragraph) => `<p style="margin:0 0 14px">${escapeEmailHtml(paragraph)}</p>`).join('')}
        ${rows ? `<table aria-label="Resumen del pago" width="100%" cellspacing="0" style="background:#f3f6fa;font-size:14px">${rows}</table>` : ''}
        <p style="margin:22px 0 24px"><a href="${escapeEmailHtml(url)}" style="display:inline-block;padding:11px 17px;border-radius:6px;background:#126149;color:#fff;font-weight:bold;text-decoration:none">${escapeEmailHtml(buttonLabel)}</a></p>
        ${note ? `<p style="font-size:13px;color:#46566a">${escapeEmailHtml(note)}</p>` : ''}
        ${requestsUrl ? `<p>Si necesitas ayuda, puedes <a href="${escapeEmailHtml(requestsUrl)}" style="color:#12519a">enviar una solicitud</a> desde tu perfil.</p>` : ''}
        <p style="margin-bottom:0">Saludos,<br>Equipo THEIA</p>
      </td></tr></table></div>`,
  };
}

export function renderPaymentLinkEmail({ name, plan, amount, dueOn, url, corrected = false }: {
  name: string | null; plan: string; amount: string; dueOn: string; url: string; corrected?: boolean;
}) {
  const firstName = name?.trim().split(/\s+/)[0];
  return renderTheiaEmail({
    title: corrected ? 'Pago de mensualidad actualizado' : 'Pago de mensualidad', url, buttonLabel: 'Pagar mensualidad',
    requestsUrl: new URL('/perfil/solicitudes', url).href,
    note: 'Este enlace está habilitado por 24 horas. Si vence, puedes abrir el cobro desde Mis mensualidades o solicitar un nuevo enlace.',
    paragraphs: [
      firstName ? `Hola, ${firstName}.` : 'Hola.',
      corrected ? 'Actualizamos el importe de este cobro. Ingresa a tu cuenta THEIA desde este enlace para pagar el monto correcto.' :
        'Ya puedes consultar tu mensualidad en tu cuenta THEIA y abrir el pago desde este enlace.',
    ],
    details: [['Plan', plan], ['Importe a pagar', amount], ['Vencimiento', dueOn]],
  });
}

export function renderPaymentReceiptEmail({ plan, amount, period, paidOn, paidTime, url }: {
  plan: string;
  amount: string;
  period: string;
  paidOn: string | null;
  paidTime: string | null;
  url: string;
}) {
  return renderTheiaEmail({
    title: 'Pago confirmado', url, buttonLabel: 'Descargar comprobante', requestsUrl: new URL('/perfil/solicitudes', url).href,
    paragraphs: ['Adjuntamos tu comprobante de pago en PDF. También puedes consultarlo desde Mis mensualidades.'],
    details: [
      ['Importe pagado', amount], ['Plan', plan],
      ...(paidOn ? [['Fecha del pago', paidTime ? `${paidOn} · ${paidTime}` : paidOn]] : []),
      ['Período pagado', period],
    ],
  });
}

export function renderOverduePaymentReminderEmail({ name, plan, amount, dueOn, url, canPay }: {
  name: string | null; plan: string; amount: string | null; dueOn: string | null; url: string; canPay: boolean;
}) {
  const firstName = name?.trim().split(/\s+/)[0];
  return renderTheiaEmail({
    title: 'Recordatorio de pago vencido', url, buttonLabel: canPay ? 'Pagar plan' : 'Regularizar suscripción',
    requestsUrl: new URL('/perfil/solicitudes', url).href,
    paragraphs: [
      firstName ? `Hola, ${firstName}.` : 'Hola.',
      `Te recordamos que tu suscripción a ${plan} está vencida. Puedes regularizarla para retomar tu plan de entrenamiento en THEIA.`,
    ],
    details: [['Plan', plan], ...(dueOn ? [['Vencimiento', dueOn]] : []), ...(amount ? [['Importe pendiente', amount]] : [])],
  });
}

export const billingNoticeTitles = {
  enabled: 'Renovación automática activada',
  disabled: 'Renovación automática desactivada',
  ended: 'Baja del plan confirmada',
} as const;

export function renderBillingNoticeEmail({ kind, plan, accessUntil, scheduled, origin }: {
  kind: keyof typeof billingNoticeTitles; plan: string; accessUntil: string | null; scheduled: boolean; origin: string;
}) {
  const requestsUrl = new URL('/perfil/solicitudes', origin).href;
  const url = new URL('/perfil/mensualidades', origin).href;
  const title = billingNoticeTitles[kind];
  if (kind === 'ended') {
    const access = accessUntil ? `Puedes seguir usando tu plan hasta el ${accessUntil}.` :
      scheduled ? 'Conservarás el acceso hasta que termine el período vigente.' : 'Tu suscripción ya finalizó.';
    return renderTheiaEmail({ title, requestsUrl, url, buttonLabel: 'Renovar plan',
      paragraphs: [scheduled ? `Confirmamos la baja de ${plan} al finalizar el período vigente.` : `Confirmamos la baja de ${plan}.`,
        access, 'Si decides volver, puedes revisar las opciones de renovación en tu perfil.'],
    });
  }
  const enabled = kind === 'enabled';
  return renderTheiaEmail({ title, requestsUrl, url, buttonLabel: 'Gestionar renovación',
    paragraphs: enabled ? [`Activamos la renovación automática de ${plan}. Los próximos períodos se cobrarán con tu tarjeta registrada.`]
      : [`Desactivamos la renovación automática de ${plan}. Puedes pagar las próximas mensualidades manualmente desde tu perfil.`],
  });
}

export async function sendEmail({ to, subject, html, text, logLabel, devUrl, replyTo, attachments }: EmailPayload) {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM ?? 'Theia <onboarding@resend.dev>';
  const smtpHost = process.env.SMTP_HOST;
  const smtpUser = process.env.SMTP_USER;
  const smtpPass = process.env.SMTP_PASS;
  const smtpPort = Number(process.env.SMTP_PORT ?? '587');
  const smtpSecure = process.env.SMTP_SECURE === 'true' || smtpPort === 465;

  if (smtpHost && smtpUser && smtpPass) {
    const transporter = nodemailer.createTransport({
      host: smtpHost,
      port: Number.isFinite(smtpPort) ? smtpPort : 587,
      secure: smtpSecure,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
      auth: {
        user: smtpUser,
        pass: smtpPass,
      },
    });

    await transporter.sendMail({
      from,
      to,
      subject,
      html,
      text,
      replyTo,
      attachments,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    return true;
  }

  if (apiKey) {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from, to, subject, html, text, reply_to: replyTo,
        attachments: attachments?.map(({ filename, content }) => ({ filename, content: content.toString('base64') })),
      }),
      signal: AbortSignal.timeout(15_000),
    });

    if (!response.ok) {
      console.error(`[${logLabel}] Error enviando email:`, await response.text());
      throw new Error('email_send_failed');
    }

    return true;
  }

  if (process.env.NODE_ENV !== 'production') {
    console.info(`[${logLabel}] Enlace para ${to}: ${devUrl}`);
    return false;
  }

  console.error(`[${logLabel}] No hay un proveedor de correo configurado.`);
  throw new Error('email_provider_not_configured');
}

function renderLinkEmail({
  title,
  greeting,
  body,
  buttonLabel,
  url,
  footer,
}: {
  title: string;
  greeting: string;
  body: string;
  buttonLabel: string;
  url: string;
  footer: string;
}) {
  const safeUrl = escapeEmailHtml(url);

  return `
    <div style="font-family:Arial,sans-serif;line-height:1.6;color:#0f172a">
      <h1 style="margin:0 0 12px">${title}</h1>
      <p>${greeting}</p>
      <p>${body}</p>
      <p>
        <a href="${safeUrl}" style="color:#2563eb;text-decoration:underline;font-weight:700">
          ${buttonLabel}
        </a>
      </p>
      <p style="font-size:13px;color:#64748b">${footer}</p>
    </div>
  `;
}

const accountSetup = {
  verify: {
    body: 'Confirma tu correo para activar tu cuenta y elegir tu contraseña.',
    buttonLabel: 'Verificar mi correo',
    note: 'Este enlace vence en 24 horas.',
    logLabel: 'email-verification',
  },
  password: {
    body: 'Elige tu contraseña para empezar a usar tu cuenta en THEIA.',
    buttonLabel: 'Crear mi contraseña',
    note: 'Este enlace vence en 1 hora.',
    logLabel: 'account-created',
  },
  google: {
    body: 'Ya puedes entrar a THEIA con Google y consultar tu perfil.',
    buttonLabel: 'Ir a mi perfil',
    note: undefined,
    logLabel: 'account-created',
  },
} as const;

export async function sendAccountCreatedEmail({ to, name, url, setup }: {
  to: string; name?: string | null; url: string; setup: keyof typeof accountSetup;
}) {
  const displayName = (name?.trim() || 'deportista').replace(/[\r\n]+/g, ' ').slice(0, 80);
  const { body, buttonLabel, note, logLabel } = accountSetup[setup];
  return sendEmail({
    to,
    ...renderTheiaEmail({
      title: 'Tu cuenta ha sido creada',
      paragraphs: [`Hola, ${displayName}.`, body],
      buttonLabel, url, note,
    }),
    logLabel,
    devUrl: url,
  });
}

export function sendVerificationEmail({ to, name, verificationUrl }: {
  to: string; name?: string | null; verificationUrl: string;
}) {
  return sendAccountCreatedEmail({ to, name, url: verificationUrl, setup: 'verify' });
}

export async function sendPasswordResetEmail({
  to,
  name,
  resetUrl,
}: {
  to: string;
  name?: string | null;
  resetUrl: string;
}) {
  const displayName = (name?.trim() || 'deportista').replace(/[\r\n]+/g, ' ').slice(0, 80);
  const safeDisplayName = escapeEmailHtml(displayName);

  return sendEmail({
    to,
    subject: 'Restablece tu contrasena Theia',
    html: renderLinkEmail({
      title: 'Restablece tu contrasena',
      greeting: `Hola ${safeDisplayName},`,
      body: 'Recibimos una solicitud para cambiar la contrasena de tu cuenta Theia.',
      buttonLabel: 'Cambiar contrasena',
      url: resetUrl,
      footer: 'Este enlace vence en 1 hora. Si no solicitaste este cambio, puedes ignorar este correo.',
    }),
    text: `Hola ${displayName}, cambia tu contrasena en Theia: ${resetUrl}`,
    logLabel: 'password-reset',
    devUrl: resetUrl,
  });
}
