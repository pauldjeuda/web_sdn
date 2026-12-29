import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';

if (existsSync('.env')) {
  process.stdout.write('Fichier .env existant conservé.\n');
  process.exit(0);
}
copyFileSync('.env.example', '.env');
let contents = readFileSync('.env', 'utf8');
const values = {
  DB_APP_PASSWORD: randomBytes(32).toString('base64url'),
  DB_MIGRATOR_PASSWORD: randomBytes(32).toString('base64url'),
  ADAPTER_TOKEN: randomBytes(32).toString('base64url'),
  ADMIN_INITIAL_PASSWORD: randomBytes(24).toString('base64url'),
};
for (const [key, value] of Object.entries(values))
  contents = contents.replace(new RegExp(`^${key}=.*$`, 'm'), `${key}=${value}`);
writeFileSync('.env', contents, { mode: 0o600 });
process.stdout.write(
  `Fichier .env privé créé. Mot de passe administrateur initial (changement forcé à la première connexion) : ${values.ADMIN_INITIAL_PASSWORD}\n`,
);
