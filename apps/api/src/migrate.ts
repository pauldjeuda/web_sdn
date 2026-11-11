import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Sequelize } from 'sequelize';
import { SequelizeStorage, Umzug } from 'umzug';

const db = new Sequelize(process.env.DB_NAME ?? 'sdn', process.env.DB_MIGRATOR_USER ?? 'sdn_migrator', process.env.DB_MIGRATOR_PASSWORD, {
  host: process.env.DB_HOST ?? 'localhost', port: Number(process.env.DB_PORT ?? 3306), dialect: 'mysql', logging: false, timezone: '+00:00',
});

async function grantRuntimePrivileges(): Promise<void> {
  const database = process.env.DB_NAME ?? 'sdn'; const appUser = process.env.DB_APP_USER ?? 'sdn_app';
  if (!/^[A-Za-z0-9_]+$/.test(database) || !/^[A-Za-z0-9_]+$/.test(appUser)) throw new Error('Database and user names must be alphanumeric/underscore.');
  const tables = ['utilisateurs', 'hotes', 'switches', 'machines', 'liens', 'regles_flux', 'modeles_politiques', 'operations'];
  for (const table of tables) await db.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON \`${database}\`.\`${table}\` TO '${appUser}'@'%'`);
  // InnoDB requires UPDATE privilege for SELECT ... FOR UPDATE. Triggers keep the audit rows immutable.
  await db.query(`GRANT SELECT, INSERT, UPDATE ON \`${database}\`.journal_audit TO '${appUser}'@'%'`);
}

async function applySchema(): Promise<void> {
  const path = resolve(process.cwd(), '../../docker/mysql/001-schema.sql');
  let sql = readFileSync(path, 'utf8').replace(/^DELIMITER.*$/gm, '');
  const triggers = [...sql.matchAll(/CREATE TRIGGER[\s\S]*?END\/\//g)].map((match) => match[0].replace(/\/$/, '').replace(/\/$/, ''));
  sql = sql.replace(/CREATE TRIGGER[\s\S]*?END\/\//g, '');
  for (const statement of sql.split(';').map((part) => part.trim()).filter(Boolean)) await db.query(statement);
  for (const trigger of triggers) await db.query(trigger);
  await grantRuntimePrivileges();
}

const umzug = new Umzug({
  migrations: [
    { name: '001-core-schema', up: applySchema },
    { name: '002-audit-lock-privilege', up: grantRuntimePrivileges },
  ],
  context: db,
  storage: new SequelizeStorage({ sequelize: db }),
  logger: console,
});

async function waitForDatabase(maxAttempts = 30): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await db.authenticate();
      return;
    } catch (error) {
      lastError = error;
      if (attempt < maxAttempts) {
        process.stderr.write(`MySQL indisponible (${attempt}/${maxAttempts}), nouvelle tentative dans 2 s.\n`);
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
    }
  }
  throw lastError;
}

try { await waitForDatabase(); await umzug.up(); process.stdout.write('Migrations SDN appliquées.\n'); }
finally { await db.close(); }
