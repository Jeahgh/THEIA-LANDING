// =============================================================================
// Prisma Client - Singleton
// =============================================================================
// Next.js recarga modulos en desarrollo. Guardar PrismaClient en globalThis evita
// abrir una conexion nueva en cada hot reload.
// =============================================================================

import { existsSync } from 'node:fs';
import { PrismaClient } from '@/generated/prisma';
import { PrismaPg } from '@prisma/adapter-pg';

const connectionString = process.env.DATABASE_URL;

function assertSafeDevelopmentDatabase(value: string | undefined) {
  if (!value || process.env.NODE_ENV === 'production') return;

  let host: string;

  try {
    const databaseUrl = new URL(value);
    if (!['postgres:', 'postgresql:'].includes(databaseUrl.protocol)) {
      throw new Error('DATABASE_URL debe usar postgresql:// o postgres://.');
    }

    if ([...databaseUrl.searchParams.keys()].some((key) => key.toLowerCase() === 'host')) {
      throw new Error('DATABASE_URL no permite reemplazar el host mediante parametros.');
    }

    host = databaseUrl.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    throw new Error('DATABASE_URL no contiene una URL valida de PostgreSQL.');
  }

  const isDockerDevelopment = process.env.THEIA_DATABASE_TARGET === 'container'
    && process.env.THEIA_CONTAINER_CONTEXT === '1'
    && existsSync('/run/theia-container-context');
  const isAllowedHost = isDockerDevelopment
    ? host === 'db'
    : ['localhost', '127.0.0.1', '::1'].includes(host);

  if (!isAllowedHost) {
    throw new Error(
      `Desarrollo rechazo DATABASE_URL con host "${host}". ` +
        'Usa el servicio local de PostgreSQL.',
    );
  }
}

assertSafeDevelopmentDatabase(connectionString);

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
};

function createPrismaClient() {
  if (!connectionString) {
    return new Proxy({} as PrismaClient, {
      get() {
        throw new Error('DATABASE_URL no esta configurada.');
      },
    });
  }

  const adapter = new PrismaPg({ connectionString });
  return new PrismaClient({ adapter });
}

export const prisma = globalForPrisma.prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}
