const { spawnSync } = require('node:child_process');
const { existsSync, readFileSync } = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');

const root = path.resolve(__dirname, '..');
const envFile = path.join(root, '.env.development.local');
const env = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {};
const origin = env.FLOW_PUBLIC_URL?.trim();
const needsTunnel = (env.FLOW_ENVIRONMENT ?? 'sandbox') === 'sandbox' &&
  env.FLOW_API_KEY?.trim() && env.FLOW_SECRET_KEY?.trim() &&
  (!origin || /^https:\/\/[a-z0-9-]+\.trycloudflare\.com\/?$/i.test(origin));

const result = spawnSync('docker', ['compose', ...(needsTunnel ? ['--profile', 'flow-tunnel'] : []),
  'up', '--build', '--force-recreate', '--remove-orphans', '--watch'], { cwd: root, stdio: 'inherit' });

if (result.error) console.error(`No se pudo iniciar Docker Compose: ${result.error.message}`);
process.exitCode = result.status ?? 1;
