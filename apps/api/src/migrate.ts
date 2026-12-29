import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Sequelize } from 'sequelize';
import { CATALOGUE } from './policy-catalog.js';
import { SequelizeStorage, Umzug } from 'umzug';

const db = new Sequelize(
  process.env.DB_NAME ?? 'sdn',
  process.env.DB_MIGRATOR_USER ?? 'sdn_migrator',
  process.env.DB_MIGRATOR_PASSWORD,
  {
    host: process.env.DB_HOST ?? 'localhost',
    port: Number(process.env.DB_PORT ?? 3306),
    dialect: 'mysql',
    logging: false,
    timezone: '+00:00',
    dialectOptions: {
      allowPublicKeyRetrieval: process.env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL === 'true',
    },
  },
);

async function grantRuntimePrivileges(): Promise<void> {
  const database = process.env.DB_NAME ?? 'sdn';
  const appUser = process.env.DB_APP_USER ?? 'sdn_app';
  if (!/^[A-Za-z0-9_]+$/.test(database) || !/^[A-Za-z0-9_]+$/.test(appUser))
    throw new Error('Database and user names must be alphanumeric/underscore.');
  const tables = [
    'utilisateurs',
    'hotes',
    'switches',
    'machines',
    'liens',
    'regles_flux',
    'modeles_politiques',
    'operations',
    'alertes',
    'taches_ressources',
  ];
  // Une base neuve n'a pas encore toutes les tables (ex. `alertes`, créée par une migration ultérieure) : seules les tables présentes reçoivent des droits ici,
  // les autres migrations rappellent cette fonction après leur création.
  const [present] = (await db.query(
    'SELECT table_name AS nom FROM information_schema.tables WHERE table_schema = ?',
    { replacements: [database] },
  )) as [Array<{ nom: string }>, unknown];
  const existing = new Set(present.map((row) => row.nom));
  for (const table of tables.filter((candidate) => existing.has(candidate)))
    await db.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON \`${database}\`.\`${table}\` TO '${appUser}'@'%'`,
    );
  // InnoDB requires UPDATE privilege for SELECT ... FOR UPDATE. Triggers keep the audit rows immutable.
  await db.query(
    `GRANT SELECT, INSERT, UPDATE ON \`${database}\`.journal_audit TO '${appUser}'@'%'`,
  );
}

async function applySchema(): Promise<void> {
  const path = resolve(process.cwd(), '../../docker/mysql/001-schema.sql');
  let sql = readFileSync(path, 'utf8').replace(/^DELIMITER.*$/gm, '');
  const triggers = [...sql.matchAll(/CREATE TRIGGER[\s\S]*?END\/\//g)].map((match) =>
    match[0].replace(/\/$/, '').replace(/\/$/, ''),
  );
  sql = sql.replace(/CREATE TRIGGER[\s\S]*?END\/\//g, '');
  for (const statement of sql
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean))
    await db.query(statement);
  for (const trigger of triggers) await db.query(trigger);
  await grantRuntimePrivileges();
}

async function createAlertsTable(): Promise<void> {
  // Une seule alerte ouverte par clé : `cle_ouverte` n'est renseignée que pour les alertes ouvertes (NULL ignoré par l'unicité).
  await db.query(`CREATE TABLE IF NOT EXISTS alertes (
    id CHAR(36) PRIMARY KEY, cle VARCHAR(120) NOT NULL, code VARCHAR(40) NOT NULL,
    gravite ENUM('avertissement','critique') NOT NULL, cible_type VARCHAR(40) NOT NULL, cible_id VARCHAR(64) NOT NULL,
    message VARCHAR(500) NOT NULL, statut ENUM('ouverte','resolue') NOT NULL DEFAULT 'ouverte',
    ouverte_le DATETIME(3) NOT NULL, resolue_le DATETIME(3) NULL,
    cle_ouverte VARCHAR(120) GENERATED ALWAYS AS (IF(statut='ouverte', cle, NULL)) STORED,
    UNIQUE KEY uq_alerte_ouverte(cle_ouverte), KEY ix_alerte_statut(statut,ouverte_le), KEY ix_alerte_code(code)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);
  await grantRuntimePrivileges();
}

async function createResourceTasksTable(): Promise<void> {
  await db.query(`CREATE TABLE IF NOT EXISTS taches_ressources (
    id CHAR(36) PRIMARY KEY, type ENUM('installation','redemarrage') NOT NULL, statut ENUM('en_cours','succes','partiel','echec') NOT NULL,
    auteur VARCHAR(190) NOT NULL, etapes JSON NOT NULL, journal JSON NOT NULL,
    cree_le DATETIME(3) NOT NULL, termine_le DATETIME(3) NULL, KEY ix_tache_date(cree_le)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);
  await grantRuntimePrivileges();
}

async function catalogueModeles(): Promise<void> {
  for (const modele of CATALOGUE) {
    await db.query(
      `INSERT INTO modeles_politiques (id,code,nom,description,schema_parametres,actif) VALUES (UUID(),:code,:nom,:description,:schema,TRUE)
       ON DUPLICATE KEY UPDATE nom=VALUES(nom), description=VALUES(description), schema_parametres=VALUES(schema_parametres), actif=TRUE, version=version+1`,
      {
        replacements: {
          code: modele.code,
          nom: modele.nom,
          description: modele.description,
          schema: JSON.stringify({ champs: modele.champs }),
        },
      },
    );
  }
}

async function uniqueActiveNamesAndAddresses(): Promise<void> {
  // Les suppressions sont logiques (supprime_le) : les unicités ne portent que sur les éléments actifs, afin de pouvoir recréer un nom
  // ou réattribuer une adresse IP libérée, tout en interdisant toute collision entre éléments actifs d'un même hôte.
  await db.query('ALTER TABLE machines DROP INDEX uq_machine_host_name');
  await db.query(
    'ALTER TABLE machines ADD COLUMN nom_actif VARCHAR(31) GENERATED ALWAYS AS (IF(supprime_le IS NULL, nom, NULL)) STORED, ADD COLUMN ip_active VARCHAR(15) GENERATED ALWAYS AS (IF(supprime_le IS NULL, adresse_ip, NULL)) STORED',
  );
  await db.query(
    'ALTER TABLE machines ADD UNIQUE KEY uq_machine_actif_nom(hote_id, nom_actif), ADD UNIQUE KEY uq_machine_actif_ip(hote_id, ip_active)',
  );
  await db.query('ALTER TABLE switches DROP INDEX uq_switch_host_name');
  await db.query(
    'ALTER TABLE switches ADD COLUMN nom_actif VARCHAR(15) GENERATED ALWAYS AS (IF(supprime_le IS NULL, nom, NULL)) STORED',
  );
  await db.query('ALTER TABLE switches ADD UNIQUE KEY uq_switch_actif_nom(hote_id, nom_actif)');
}

const umzug = new Umzug({
  migrations: [
    { name: '001-core-schema', up: applySchema },
    { name: '002-audit-lock-privilege', up: grantRuntimePrivileges },
    { name: '003-alertes', up: createAlertsTable },
    { name: '004-unicite-elements-actifs', up: uniqueActiveNamesAndAddresses },
    { name: '005-catalogue-modeles', up: catalogueModeles },
    {
      name: '006-comptes-supprimes',
      up: async () => {
        await db.query(
          "ALTER TABLE utilisateurs MODIFY etat ENUM('actif','desactive','supprime') NOT NULL DEFAULT 'actif'",
        );
      },
    },
    { name: '007-taches-ressources', up: createResourceTasksTable },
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
        process.stderr.write(
          `MySQL indisponible (${attempt}/${maxAttempts}), nouvelle tentative dans 2 s.\n`,
        );
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
    }
  }
  throw lastError;
}

try {
  await waitForDatabase();
  await umzug.up();
  process.stdout.write('Migrations SDN appliquées.\n');
} finally {
  await db.close();
}
