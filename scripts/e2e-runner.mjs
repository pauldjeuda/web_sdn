import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

function readEnvFile() {
  try {
    return Object.fromEntries(
      readFileSync(resolve('.env'), 'utf8')
        .split(/\r?\n/)
        .filter((line) => line && !line.startsWith('#') && line.includes('='))
        .map((line) => {
          const separator = line.indexOf('=');
          return [line.slice(0, separator), line.slice(separator + 1)];
        }),
    );
  } catch {
    throw new Error('`.env` introuvable. Lancez `make up` avant `npm run e2e`.');
  }
}

const localEnv = readEnvFile();
process.env.E2E_ADMIN_EMAIL ??= localEnv.ADMIN_EMAIL ?? 'admin@sdn.local';
process.env.E2E_ADMIN_PASSWORD ??= localEnv.E2E_ADMIN_PASSWORD ?? localEnv.ADMIN_INITIAL_PASSWORD;
process.env.ADMIN_INITIAL_PASSWORD ??= localEnv.ADMIN_INITIAL_PASSWORD;
const cli = resolve('node_modules/@playwright/test/cli.js');
const result = spawnSync(process.execPath, [cli, 'test'], { stdio: 'inherit', env: process.env });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
