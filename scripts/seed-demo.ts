import { randomBytes, randomUUID } from 'node:crypto';
import argon2 from 'argon2';
import { initializeDatabase, sequelize, User } from '../apps/api/src/db.js';
import { config } from '../apps/api/src/config.js';

async function addUser(nom: string, email: string, role: User['role'], password: string): Promise<void> {
  if (await User.findOne({ where: { email } })) return;
  const hash = await argon2.hash(password, { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 });
  await User.create({ id: randomUUID(), nom, email, role, etat: 'actif', motDePasseHash: hash, tentativesEchec: 0, tokenVersion: 1, doitChangerMotDePasse: true });
  process.stdout.write(`Compte ${role} créé · ${email} · mot de passe temporaire : ${password}\n`);
}
async function seedTopology(): Promise<void> {
  const hostId = '30000000-0000-4000-8000-000000000001';
  for (let index = 1; index <= 3; index += 1) {
    const id = `20000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
    await sequelize.query(
      `INSERT IGNORE INTO switches (id,hote_id,nom,dpid,controleur,etat,statut_sync)
       VALUES (:id,:host,:name,:dpid,'tcp:simulator:6653','actif','applique')`,
      { replacements: { id, host: hostId, name: `s${index}`, dpid: `000000000000000${index}` } },
    );
  }
  for (let index = 1; index <= 6; index += 1) {
    const switchIndex = Math.ceil(index / 2);
    const id = `40000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
    await sequelize.query(
      `INSERT IGNORE INTO machines (id,hote_id,switch_id,nom,etat,vcpu,memoire_mo,disque_go,image,adresse_mac,adresse_ip,port_ovs,statut_sync)
       VALUES (:id,:host,:switch,:name,'demarree',2,2048,20,'debian-12',:mac,:ip,:port,'applique')`,
      { replacements: { id, host: hostId, switch: `20000000-0000-4000-8000-${String(switchIndex).padStart(12, '0')}`, name: `vm${index}`, mac: `02:00:00:00:10:${index.toString(16).padStart(2, '0')}`, ip: `10.10.0.${10 + index}`, port: `v${index}` } },
    );
  }
  for (let index = 1; index <= 2; index += 1) {
    await sequelize.query(
      `INSERT IGNORE INTO liens (id,type,extremite_a_type,extremite_a_id,extremite_b_type,extremite_b_id,etat,debit_max_mbps,statut_sync)
       VALUES (:id,'switch_switch','switch',:a,'switch',:b,'actif',1000,'applique')`,
      { replacements: { id: `50000000-0000-4000-8000-${String(index).padStart(12, '0')}`, a: `20000000-0000-4000-8000-${String(index).padStart(12, '0')}`, b: `20000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}` } },
    );
  }
  const templates = [
    ['isolation', 'Isolation', 'Isole totalement une ou plusieurs machines.'],
    ['pare_feu_simple', 'Pare-feu simple', 'Autorise ou bloque des protocoles et ports ciblés.'],
    ['limitation_debit', 'Limitation de débit', 'Limite le débit entrant ou sortant.'],
  ] as const;
  for (const [code, nom, description] of templates) await sequelize.query(
    'INSERT IGNORE INTO modeles_politiques (id,code,nom,description,schema_parametres,actif) VALUES (:id,:code,:name,:description,JSON_OBJECT(),TRUE)',
    { replacements: { id: randomUUID(), code, name: nom, description } },
  );
}

try {
  await initializeDatabase();
  await addUser('Administrateur', config.ADMIN_EMAIL.toLowerCase(), 'administrateur', config.ADMIN_INITIAL_PASSWORD);
  for (const [name, email, role] of [['Opérateur', 'operateur@sdn.local', 'operateur'], ['Observateur', 'observateur@sdn.local', 'observateur']] as const) {
    await addUser(name, email, role, randomBytes(18).toString('base64url'));
  }
  await seedTopology();
} finally { await sequelize.close(); }
