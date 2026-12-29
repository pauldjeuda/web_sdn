/**
 * Initialise une base NEUVE pour le mode réel : compte administrateur (mot de passe initial à changer) et hôte réel.
 * Aucune donnée de démonstration. Idempotent. Refuse une base contenant déjà la topologie simulée.
 * Variables : ADMIN_EMAIL, ADMIN_INITIAL_PASSWORD (obligatoires, déjà dans .env), REAL_HOST_NAME, REAL_HOST_ADDRESS, REAL_AGENT_PORT.
 */
import { randomUUID } from 'node:crypto';
import argon2 from 'argon2';
import { QueryTypes } from 'sequelize';
import { initializeDatabase, sequelize, User } from './db.js';
import { config } from './config.js';

const HOST_ID = '30000000-0000-4000-8000-000000000001';
const name = process.env.REAL_HOST_NAME ?? 'hote-reel-01';
const address = process.env.REAL_HOST_ADDRESS ?? 'localhost';
const port = Number(process.env.REAL_AGENT_PORT ?? 8443);

try {
  if (config.INFRA_MODE !== 'real')
    throw new Error('INFRA_MODE=real est requis pour initialiser un hôte réel.');
  if (!/^[a-z][a-z0-9-]{1,98}$/.test(name) || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('REAL_HOST_NAME ou REAL_AGENT_PORT invalide.');
  await initializeDatabase();
  const demo = await sequelize.query<{ total: number }>(
    "SELECT COUNT(*) AS total FROM switches WHERE controleur LIKE '%simulator%'",
    { type: QueryTypes.SELECT },
  );
  if ((demo[0]?.total ?? 0) > 0)
    throw new Error(
      'Cette base contient la topologie de démonstration : utiliser une base neuve pour le mode réel.',
    );
  const email = config.ADMIN_EMAIL.toLowerCase();
  if (process.env.ADMIN_SETUP === 'web')
    process.stdout.write('Le premier administrateur sera créé depuis l’interface.\n');
  else if (!(await User.findOne({ where: { email } }))) {
    const hash = await argon2.hash(config.ADMIN_INITIAL_PASSWORD, {
      type: argon2.argon2id,
      memoryCost: 19_456,
      timeCost: 2,
      parallelism: 1,
    });
    await User.create({
      id: randomUUID(),
      nom: 'Administrateur',
      email,
      role: 'administrateur',
      etat: 'actif',
      motDePasseHash: hash,
      tentativesEchec: 0,
      tokenVersion: 1,
      doitChangerMotDePasse: true,
    } as never);
    process.stdout.write(
      `Compte administrateur créé : ${email} (changement du mot de passe imposé à la première connexion).\n`,
    );
  }
  await sequelize.query(
    "UPDATE hotes SET nom=:name, adresse=:address, port_agent=:port, mode='reel', etat='inconnu', modifie_le=NOW(3) WHERE id=:id",
    { replacements: { id: HOST_ID, name, address, port } },
  );
  process.stdout.write(`Hôte réel prêt : ${name} (${address}:${port}).\n`);
} finally {
  await sequelize.close();
}
