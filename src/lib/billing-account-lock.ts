import type { Prisma } from '@/generated/prisma';

export async function lockBillingAccount(transaction: Prisma.TransactionClient, userId: string, environment: string) {
  const key = `theia:billing:${environment}:${userId}`;
  await transaction.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))::text`;
}
