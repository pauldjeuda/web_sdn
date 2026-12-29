import { QueryTypes } from 'sequelize';
import { sequelize } from './db.js';
import { hashEntry, verifyEntries, type AuditRow } from './audit-chain.js';

export { hashEntry, verifyEntries };
export type AuditEntry = AuditRow;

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

/** Interblocage (1213) ou délai de verrou (1205) : l'écriture du journal est rejouée, jamais perdue. */
const isRetryable = (error: unknown): boolean => {
  const errno = (error as { parent?: { errno?: number } } | null)?.parent?.errno;
  return errno === 1213 || errno === 1205;
};
export async function appendAudit(input: AuditInput): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await appendAuditOnce(input);
      return;
    } catch (error) {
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
      {
        replacements: {
          ...row,
          horodatage: timestamp.toISOString().slice(0, 23).replace('T', ' '),
          avant: row.avant === null ? null : JSON.stringify(row.avant),
          apres: row.apres === null ? null : JSON.stringify(row.apres),
          hash,
        },
        transaction,
      },
    );
  });
}

export async function verifyAuditChain(): Promise<{
  valide: boolean;
  total: number;
  invalide_a?: number;
}> {
  return verifyEntries(
    await sequelize.query<AuditRow>('SELECT * FROM journal_audit ORDER BY id ASC', {
      type: QueryTypes.SELECT,
    }),
  );
}

export type AuditFilters = {
  auteur?: string;
  action?: string;
  resultat?: 'succes' | 'echec' | 'refus';
  cible_type?: string;
  cible_id?: string;
  operation_id?: string;
  depuis?: string;
  jusqua?: string;
  avant_id?: number;
};
function whereOf(filters: AuditFilters): { clause: string; replacements: Record<string, unknown> } {
  const parts: string[] = [];
  const replacements: Record<string, unknown> = {};
  const like = (value: string): string => `%${value.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  if (filters.auteur) {
    parts.push('auteur_email LIKE :auteur');
    replacements.auteur = like(filters.auteur);
  }
  if (filters.action) {
    parts.push('action LIKE :action');
    replacements.action = `${filters.action.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  }
  if (filters.resultat) {
    parts.push('resultat = :resultat');
    replacements.resultat = filters.resultat;
  }
  if (filters.cible_type) {
    parts.push('cible_type = :cible_type');
    replacements.cible_type = filters.cible_type;
  }
  if (filters.cible_id) {
    parts.push('cible_id = :cible_id');
    replacements.cible_id = filters.cible_id;
  }
  if (filters.operation_id) {
    parts.push('operation_id = :operation_id');
    replacements.operation_id = filters.operation_id;
  }
  if (filters.depuis) {
    parts.push('horodatage >= :depuis');
    replacements.depuis = filters.depuis.slice(0, 23).replace('T', ' ').replace('Z', '');
  }
  if (filters.jusqua) {
    parts.push('horodatage <= :jusqua');
    replacements.jusqua = filters.jusqua.slice(0, 23).replace('T', ' ').replace('Z', '');
  }
  if (filters.avant_id !== undefined) {
    parts.push('id < :avant_id');
    replacements.avant_id = filters.avant_id;
  }
  return { clause: parts.length ? `WHERE ${parts.join(' AND ')}` : '', replacements };
}
export async function listAudit(
  limit: number,
  filters: AuditFilters = {},
): Promise<{ items: AuditRow[]; total: number; prochain_id: number | null }> {
  const { clause, replacements } = whereOf(filters);
  const { avant_id: _ignored, ...countFilters } = filters;
  const count = whereOf(countFilters);
  const items = await sequelize.query<AuditRow>(
    `SELECT * FROM journal_audit ${clause} ORDER BY id DESC LIMIT :limit`,
    { replacements: { ...replacements, limit }, type: QueryTypes.SELECT },
  );
  const [total] = await sequelize.query<{ total: number }>(
    `SELECT COUNT(*) AS total FROM journal_audit ${count.clause}`,
    { replacements: count.replacements, type: QueryTypes.SELECT },
  );
  return {
    items,
    total: Number(total?.total ?? 0),
    prochain_id: items.length === limit ? Number(items.at(-1)?.id) : null,
  };
}
/** Entrées filtrées par ordre chronologique, pour export (jamais plus de `max`). */
export async function exportAudit(filters: AuditFilters, max: number): Promise<AuditRow[]> {
  const { clause, replacements } = whereOf(filters);
  const rows = await sequelize.query<AuditRow>(
    `SELECT * FROM journal_audit ${clause} ORDER BY id DESC LIMIT :max`,
    { replacements: { ...replacements, max }, type: QueryTypes.SELECT },
  );
  return rows.reverse();
}
/** Vérifie la chaîne sur toute la plage d'identifiants [first, last], même si l'export est filtré (les entrées exportées ne sont alors pas contiguës). */
export async function verifyRange(
  firstId: string | number,
  lastId: string | number,
): Promise<{ valide: boolean; total: number; invalide_a?: number }> {
  const rows = await sequelize.query<AuditRow>(
    'SELECT * FROM journal_audit WHERE id BETWEEN :first AND :last ORDER BY id ASC',
    { replacements: { first: firstId, last: lastId }, type: QueryTypes.SELECT },
  );
  return verifyEntries(rows, await anchorBefore(firstId));
}
export async function anchorBefore(firstId: string | number): Promise<string> {
  const [row] = await sequelize.query<{ hash: string }>(
    'SELECT hash FROM journal_audit WHERE id < :id ORDER BY id DESC LIMIT 1',
    { replacements: { id: firstId }, type: QueryTypes.SELECT },
  );
  return row?.hash ?? '0'.repeat(64);
}
