const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { parseEnv } = require('node:util');

const projectRoot = path.resolve(__dirname, '..');
const environmentFile = process.env.THEIA_PRODUCTION_ENV_FILE
  || path.join(projectRoot, '.env.production-ops.local');
const action = process.argv[2];
const forwardedArgs = process.argv.slice(3);
const prismaCli = path.join(projectRoot, 'node_modules', 'prisma', 'build', 'index.js');

function fail(message) {
  console.error(`ERROR: ${message}`);
  process.exit(1);
}

let productionEnvironment;
try {
  productionEnvironment = parseEnv(fs.readFileSync(environmentFile, 'utf8'));
} catch (error) {
  fail(`No se pudo leer el archivo indicado por THEIA_PRODUCTION_ENV_FILE: ${error.message}`);
}

const productionDatabaseUrl = productionEnvironment.THEIA_PRODUCTION_DATABASE_URL
  || productionEnvironment.DIRECT_URL
  || productionEnvironment.DATABASE_URL;

if (!productionDatabaseUrl) {
  fail('Falta DIRECT_URL o DATABASE_URL en el archivo de produccion.');
}

let parsedUrl;

try {
  parsedUrl = new URL(productionDatabaseUrl);
} catch {
  fail('THEIA_PRODUCTION_DATABASE_URL no contiene una URL valida.');
}

if (!['postgres:', 'postgresql:'].includes(parsedUrl.protocol)) {
  fail('THEIA_PRODUCTION_DATABASE_URL debe usar postgresql:// o postgres://.');
}

if ([...parsedUrl.searchParams.keys()].some((key) => key.toLowerCase() === 'host')) {
  fail('THEIA_PRODUCTION_DATABASE_URL no permite reemplazar el host mediante parametros.');
}

const host = parsedUrl.hostname.replace(/^\[|\]$/g, '').toLowerCase();

if (['localhost', '127.0.0.1', '::1'].includes(host)) {
  fail('La operacion de produccion rechazo una URL loopback.');
}

const databaseName = decodeURIComponent(parsedUrl.pathname.replace(/^\//, '')) || '(sin nombre)';
console.log(`THEIA produccion: destino ${parsedUrl.hostname}:${parsedUrl.port || '5432'}/${databaseName}.`);

if (action === 'deploy' && !forwardedArgs.includes('--confirm-production')) {
  fail('Para aplicar migraciones repite el comando con: -- --confirm-production');
}

if (!['status', 'deploy'].includes(action)) {
  fail(`Accion de produccion desconocida: ${action ?? '(ninguna)'}.`);
}

const prismaAction = action === 'status' ? ['migrate', 'status'] : ['migrate', 'deploy'];
const childEnvironment = {
  ...process.env,
  NODE_ENV: 'production',
  THEIA_DATABASE_TARGET: 'production',
  THEIA_PRODUCTION_DATABASE_URL: productionDatabaseUrl,
};
const result = spawnSync(process.execPath, [prismaCli, ...prismaAction], {
  cwd: projectRoot,
  env: childEnvironment,
  stdio: 'inherit',
  shell: false,
});

if (result.error) {
  fail(`No se pudo ejecutar Prisma: ${result.error.message}`);
}

process.exit(result.status ?? 1);
