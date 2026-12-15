'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { Prisma, Role } from '@/generated/prisma';
import { requireAdmin } from '@/lib/authz';
import { prisma } from '@/lib/prisma';
import type { CreateUserResult, UserActionState } from '@/lib/admin-user-types';
import { sendUserPasswordReset } from '@/lib/password-reset';
import { getEmailVerificationIdentifier, getPasswordResetIdentifier } from '@/lib/email-verification';
import { consumeRateLimit } from '@/lib/rate-limit';

export async function createUser(formData: FormData): Promise<CreateUserResult> {
  const actor = await requireAdmin('/admin/usuarios');
  const name = String(formData.get('name') ?? '').trim();
  const email = String(formData.get('email') ?? '').trim().toLowerCase();
  const phone = String(formData.get('phone') ?? '').trim();
  const roleValue = String(formData.get('role') ?? '');
  if (name.length < 2 || name.length > 80) return { error: 'Ingresa un nombre de entre 2 y 80 caracteres.' };
  if (email.length > 254 || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)) return { error: 'Ingresa un correo válido.' };
  if (phone.length > 40) return { error: 'El teléfono no puede superar 40 caracteres.' };
  if (!Object.values(Role).includes(roleValue as Role)) return { error: 'Selecciona un rol válido.' };
  const limit = consumeRateLimit({ scope: 'admin-create-user', identifiers: [actor.id], limit: 20, windowMs: 60 * 60 * 1000 });
  if (!limit.allowed) return { error: 'Has creado varias cuentas. Inténtalo más tarde.' };

  let user;
  try {
    if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) {
      return { error: 'Ya existe un usuario con ese correo.' };
    }
    user = await prisma.user.create({
      data: { name, email, phone: phone || null, role: roleValue as Role, isActive: true },
      select: { id: true, name: true, email: true },
    });
  } catch (cause) {
    if (cause instanceof Prisma.PrismaClientKnownRequestError && cause.code === 'P2002') {
      return { error: 'Ya existe un usuario con ese correo.' };
    }
    return { error: 'No se pudo crear el usuario. Inténtalo nuevamente.' };
  }

  revalidatePath('/admin/usuarios');
  try {
    if (await sendUserPasswordReset({ email, name: user.name }, 'account-created')) {
      return { created: true, message: 'Usuario creado. Enviamos un correo para que establezca su contraseña.', tone: 'success' };
    }
  } catch {
    // La cuenta ya está creada. El envío se puede reintentar desde su ficha.
  }
  return { created: true, message: 'Usuario creado. El correo no se envió; puedes reenviarlo desde su ficha.', tone: 'info' };
}

export async function updateUser(userId: string, _previous: UserActionState, formData: FormData): Promise<UserActionState> {
  const actor = await requireAdmin('/admin/usuarios');
  const roleValue = String(formData.get('role') ?? '');
  if (!Object.values(Role).includes(roleValue as Role)) return { error: 'Selecciona un rol válido.' };
  const role = roleValue as Role;
  const isActive = formData.get('isActive') === 'on';

  try {
    const error = await prisma.$transaction(async (transaction) => {
      const target = await transaction.user.findUnique({
        where: { id: userId },
        select: { id: true, role: true, isActive: true,
          billingSubscriptions: { where: { closedAt: null, cancelAtPeriodEnd: false }, select: { id: true }, take: 1 },
        },
      });
      if (!target) return 'El usuario ya no existe.';
      if (!isActive && target.billingSubscriptions?.length) {
        return 'Cancela primero la renovación en Pagos y mensualidades para desactivar esta cuenta.';
      }
      const removesAdminAccess = target.role === Role.ADMIN && (role !== Role.ADMIN || !isActive);
      if (target.id === actor.id && removesAdminAccess) return 'No puedes quitarte el acceso de administrador.';
      if (removesAdminAccess && await transaction.user.count({ where: { role: Role.ADMIN, isActive: true } }) <= 1) {
        return 'Debe quedar al menos un administrador habilitado.';
      }
      const shouldRevokeSessions = target.role !== role || target.isActive !== isActive;
      await transaction.user.update({ where: { id: userId }, data: {
        role, isActive,
        ...(shouldRevokeSessions ? { sessionVersion: { increment: 1 } } : {}),
      } });
      return null;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    if (error) return { error };
  } catch (cause) {
    if (cause instanceof Prisma.PrismaClientKnownRequestError) {
      if (cause.code === 'P2034') return { error: 'La cuenta cambió mientras la editabas. Revisa los datos e inténtalo de nuevo.' };
    }
    throw cause;
  }
  revalidatePath('/admin/usuarios');
  revalidatePath('/perfil');
  return { success: 'Cambios guardados.' };
}

export async function sendUserRecoveryEmail(userId: string, _previous: UserActionState): Promise<UserActionState> {
  const actor = await requireAdmin('/admin/usuarios');
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, name: true, isActive: true } });
  if (!user?.email) return { error: 'El usuario no tiene un correo registrado.' };
  if (!user.isActive) return { error: 'Habilita y guarda la cuenta antes de enviar el correo de recuperación.' };
  const limit = consumeRateLimit({ scope: 'email-password-reset', identifiers: [user.email], limit: 5, windowMs: 60 * 60 * 1_000 });
  const actorLimit = consumeRateLimit({ scope: 'admin-password-reset', identifiers: [actor.id], limit: 20, windowMs: 60 * 60 * 1_000 });
  if (!limit.allowed || !actorLimit.allowed) return { error: 'Se han solicitado varios correos. Inténtalo más tarde.' };
  try {
    const sent = await sendUserPasswordReset({ email: user.email, name: user.name });
    return sent ? { success: `Correo de recuperación enviado a ${user.email}.` } : { error: 'El envío de correos no está configurado en este entorno.' };
  } catch {
    return { error: 'No se pudo enviar el correo. Revisa la configuración de correo e inténtalo de nuevo.' };
  }
}

export async function deleteUser(userId: string) {
  const actor = await requireAdmin('/admin/usuarios');

  if (userId === actor.id) {
    redirectDeleteError('self-delete');
  }

  let error: string | null;
  try {
    error = await prisma.$transaction(async (transaction) => {
      const target = await transaction.user.findUnique({
        where: { id: userId },
        select: {
          id: true, role: true, isActive: true, email: true,
          _count: { select: { billingSubscriptions: true, billingCheckouts: true } },
        },
      });

      if (!target) return 'not-found';

      if (target.role === Role.ADMIN && target.isActive) {
        const activeAdmins = await transaction.user.count({
          where: { role: Role.ADMIN, isActive: true },
        });
        if (activeAdmins <= 1) return 'last-admin';
      }

      if (target._count.billingSubscriptions) return 'billing-history';
      if (target._count.billingCheckouts) {
        // Una orden emitida por Flow puede confirmarse tarde. Los intentos abiertos se concilian antes de poder borrarlos.
        const discarded = await transaction.billingCheckout.deleteMany({ where: {
          userId, status: { in: ['REJECTED', 'EXPIRED'] }, checkedAt: { not: null },
          flowOrder: null, checkoutUrl: null, subscriptionId: null, paidAt: null, receivedAmount: null,
        } });
        if (discarded.count !== target._count.billingCheckouts) throw new CheckoutHistoryError();
      }
      if (target.email) await transaction.verificationToken.deleteMany({ where: {
        identifier: { in: [getEmailVerificationIdentifier(target.email), getPasswordResetIdentifier(target.email)] },
      } });
      await transaction.user.delete({ where: { id: userId } });
      return null;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (cause) {
    if (cause instanceof CheckoutHistoryError) redirectDeleteError('billing-checkout');
    if (cause instanceof Prisma.PrismaClientKnownRequestError && cause.code === 'P2003') {
      redirectDeleteError('billing-related');
    }
    if (cause instanceof Prisma.PrismaClientKnownRequestError && cause.code === 'P2034') {
      redirectDeleteError('conflict');
    }
    throw cause;
  }

  if (error) redirectDeleteError(error);

  revalidatePath('/admin/usuarios');
  redirect('/admin/usuarios?eliminado=1');
}

class CheckoutHistoryError extends Error {}

function redirectDeleteError(error: string): never {
  redirect('/admin/usuarios?' + new URLSearchParams({ error, attempt: String(Date.now()) }));
}
