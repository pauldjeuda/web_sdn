import { createHash } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import { sequelize } from './db.js';

type AuditInput = {
  authorId?: string | null;
  authorEmail: string;
  action: string;
  targetType: string;
  targetId: string;
  result?: 'succes' | 'echec' | 'refus';
  operationId?: string | null;
  ip?: string;
  userAgent?: string;
  before?: unknown;
  after?: unknown;
};
type AuditRow = { id: string | number; horodatage: Date | string; auteur_id: string | null; auteur_email: string; action: string; cible_type: string; cible_id: string; avant: unknown; apres: unknown; resultat: 'succes' | 'echec' | 'refus'; operation_id: string | null; ip: string; user_agent: string; hash_precedent: string; hash: string };

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`).join(',')}}`;
}

function hashEntry(row: Omit<AuditRow, 'id' | 'hash'>): string {
  return createHash('sha256').update(canonical({
    horodatage: row.horodatage instanceof Date ? row.horodatage.toISOString() : new Date(row.horodatage).toISOString(),
    auteur_id: row.auteur_id, auteur_email: row.auteur_email, action: row.action,
    cible_type: row.cible_type, cible_id: row.cible_id, avant: row.avant ?? null, apres: row.apres ?? null,
    resultat: row.resultat, operation_id: row.operation_id, ip: row.ip, user_agent: row.user_agent,
    hash_precedent: row.hash_precedent,
  })).digest('hex');
}

function matchesStoredHash(row: AuditRow): boolean {
  if (hashEntry(row) === row.hash) return true;
  // Older writes passed Date objects through mysql2, which stored DATETIME values at second precision.
  const timestamp = new Date(row.horodatage);
  if (timestamp.getUTCMilliseconds() !== 0) return false;
  for (let millisecond = 1; millisecond < 1000; millisecond += 1) {
    timestamp.setUTCMilliseconds(millisecond);
    if (hashEntry({ ...row, horodatage: timestamp }) === row.hash) return true;
  }
  return false;
}

/** Interblocage (1213) ou délai de verrou (1205) : l'écriture du journal est rejouée, jamais perdue. */
const isRetryable = (error: unknown): boolean => { const errno = (error as { parent?: { errno?: number } } | null)?.parent?.errno; return errno === 1213 || errno === 1205; };
export async function appendAudit(input: AuditInput): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try { await appendAuditOnce(input); return; }
    catch (error) {
      if (!isRetryable(error) || attempt >= 6) throw error;
      await new Promise((resolve) => setTimeout(resolve, 15 * 2 ** attempt + Math.random() * 25));
    }
  }
}
async function appendAuditOnce(input: AuditInput): Promise<void> {
  await sequelize.transaction(async (transaction) => {
    const previous = await sequelize.query<AuditRow>(
      'SELECT id, hash FROM journal_audit ORDER BY id DESC LIMIT 1 FOR UPDATE',
      { type: QueryTypes.SELECT, transaction },
    );
    const timestamp = new Date();
    const row: Omit<AuditRow, 'id' | 'hash'> = {
      horodatage: timestamp,
      auteur_id: input.authorId ?? null,
      auteur_email: input.authorEmail.slice(0, 190),
      action: input.action.slice(0, 80),
      cible_type: input.targetType.slice(0, 40),
      cible_id: input.targetId.slice(0, 40),
      avant: input.before ?? null,
      apres: input.after ?? null,
      resultat: input.result ?? 'succes',
      operation_id: input.operationId ?? null,
      ip: (input.ip ?? '127.0.0.1').slice(0, 45),
      user_agent: (input.userAgent ?? 'sdn-worker').slice(0, 255),
      hash_precedent: previous[0]?.hash ?? '0'.repeat(64),
    };
    const hash = hashEntry(row);
    await sequelize.query(
      `INSERT INTO journal_audit (horodatage,auteur_id,auteur_email,action,cible_type,cible_id,\`avant\`,\`apres\`,resultat,operation_id,ip,user_agent,hash_precedent,hash)
       VALUES (:horodatage,:auteur_id,:auteur_email,:action,:cible_type,:cible_id,:avant,:apres,:resultat,:operation_id,:ip,:user_agent,:hash_precedent,:hash)`,
      { replacements: { ...row, horodatage: timestamp.toISOString().slice(0, 23).replace('T', ' '), avant: row.avant === null ? null : JSON.stringify(row.avant), apres: row.apres === null ? null : JSON.stringify(row.apres), hash }, transaction },
    );
  });
}

export async function verifyAuditChain(): Promise<{ valide: boolean; total: number; invalide_a?: number }> {
  const rows = await sequelize.query<AuditRow>('SELECT * FROM journal_audit ORDER BY id ASC', { type: QueryTypes.SELECT });
  let previous = '0'.repeat(64);
  for (const [index, row] of rows.entries()) {
    if (row.hash_precedent !== previous || !matchesStoredHash(row)) return { valide: false, total: rows.length, invalide_a: index + 1 };
    previous = row.hash;
  }
  return { valide: true, total: rows.length };
}

export async function listAudit(limit: number): Promise<AuditRow[]> {
  return sequelize.query<AuditRow>('SELECT * FROM journal_audit ORDER BY id DESC LIMIT :limit', { replacements: { limit }, type: QueryTypes.SELECT });
}
