import { randomUUID } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import { sequelize } from './db.js';
import { publishSdnEvent } from './events.js';

/** Codes d'alerte du cahier de conception (table `alertes`). */
export const ALERT_CODES = [
  'SWITCH_DISCONNECTED',
  'LINK_DOWN',
  'VM_CRASHED',
  'DRIFT_DETECTED',
  'CONTROLLER_UNREACHABLE',
  'AGENT_UNREACHABLE',
] as const;
export type AlertCode = (typeof ALERT_CODES)[number];
export type AlertInput = {
  cle: string;
  code: AlertCode;
  gravite: 'avertissement' | 'critique';
  cibleType: string;
  cibleId: string;
  message: string;
};
export type AlertView = {
  id: string;
  cle: string;
  code: AlertCode;
  gravite: 'avertissement' | 'critique';
  cible_type: string;
  cible_id: string;
  message: string;
  statut: 'ouverte' | 'resolue';
  ouverte_le: string;
  resolue_le: string | null;
};
type AlertRow = Omit<AlertView, 'ouverte_le' | 'resolue_le'> & {
  ouverte_le: Date | string;
  resolue_le: Date | string | null;
};

const iso = (value: Date | string | null): string | null =>
  value === null
    ? null
    : new Date(value instanceof Date ? value : `${String(value).replace(' ', 'T')}Z`).toISOString();
const view = (row: AlertRow): AlertView => ({
  ...row,
  ouverte_le: iso(row.ouverte_le) as string,
  resolue_le: iso(row.resolue_le),
});
const COLUMNS = 'id,cle,code,gravite,cible_type,cible_id,message,statut,ouverte_le,resolue_le';

/** Ouvre l'alerte, ou rafraîchit son message si elle est déjà ouverte. Renvoie vrai si elle vient d'être ouverte. */
export async function openAlert(input: AlertInput): Promise<boolean> {
  const id = randomUUID();
  const [, meta] = (await sequelize.query(
    `INSERT INTO alertes (id,cle,code,gravite,cible_type,cible_id,message,statut,ouverte_le)
     VALUES (:id,:cle,:code,:gravite,:cibleType,:cibleId,:message,'ouverte',NOW(3))
     ON DUPLICATE KEY UPDATE message=VALUES(message), gravite=VALUES(gravite)`,
    { replacements: { ...input, id, message: input.message.slice(0, 500) } },
  )) as unknown as [unknown, { affectedRows?: number } | number];
  const created = (typeof meta === 'number' ? meta : Number(meta.affectedRows)) === 1;
  if (created) {
    const [row] = await sequelize.query<AlertRow>(`SELECT ${COLUMNS} FROM alertes WHERE id=:id`, {
      replacements: { id },
      type: QueryTypes.SELECT,
    });
    if (row)
      await publishSdnEvent({ type: 'alert.raised', minimum_role: 'observateur', data: view(row) });
  }
  return created;
}

/** Résout l'alerte ouverte portant cette clé (sans effet si elle n'existe pas). */
export async function resolveAlert(cle: string): Promise<boolean> {
  const rows = await sequelize.query<AlertRow>(
    `SELECT ${COLUMNS} FROM alertes WHERE cle=:cle AND statut='ouverte'`,
    { replacements: { cle }, type: QueryTypes.SELECT },
  );
  if (!rows.length) return false;
  await sequelize.query(
    "UPDATE alertes SET statut='resolue', resolue_le=NOW(3) WHERE cle=:cle AND statut='ouverte'",
    { replacements: { cle } },
  );
  for (const row of rows)
    await publishSdnEvent({
      type: 'alert.cleared',
      minimum_role: 'observateur',
      data: { ...view(row), statut: 'resolue', resolue_le: new Date().toISOString() },
    });
  return true;
}

/** Résout les alertes ouvertes d'un code donné dont la clé n'est plus dans `activeKeys`. */
export async function resolveAlertsNotIn(
  codes: readonly AlertCode[],
  activeKeys: ReadonlySet<string>,
): Promise<void> {
  const open = await sequelize.query<{ cle: string }>(
    "SELECT cle FROM alertes WHERE statut='ouverte' AND code IN (:codes)",
    { replacements: { codes: [...codes] }, type: QueryTypes.SELECT },
  );
  for (const item of open) if (!activeKeys.has(item.cle)) await resolveAlert(item.cle);
}

export async function listAlerts(
  statut: 'ouverte' | 'resolue' | 'toutes' = 'ouverte',
  limit = 100,
): Promise<AlertView[]> {
  const rows = await sequelize.query<AlertRow>(
    `SELECT ${COLUMNS} FROM alertes ${statut === 'toutes' ? '' : 'WHERE statut=:statut'} ORDER BY ouverte_le DESC, id LIMIT :limit`,
    { replacements: { statut, limit }, type: QueryTypes.SELECT },
  );
  return rows.map(view);
}
