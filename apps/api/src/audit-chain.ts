import { createHash } from 'node:crypto';

/** Chaînage et vérification du journal : fonctions pures, sans accès à la base. */
export type AuditRow = {
  id: string | number;
  horodatage: Date | string;
  auteur_id: string | null;
  auteur_email: string;
  action: string;
  cible_type: string;
  cible_id: string;
  avant: unknown;
  apres: unknown;
  resultat: 'succes' | 'echec' | 'refus';
  operation_id: string | null;
  ip: string;
  user_agent: string;
  hash_precedent: string;
  hash: string;
};

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`).join(',')}}`;
}

export function hashEntry(row: Omit<AuditRow, 'id' | 'hash'>): string {
  return createHash('sha256')
    .update(
      canonical({
        horodatage:
          row.horodatage instanceof Date
            ? row.horodatage.toISOString()
            : new Date(row.horodatage).toISOString(),
        auteur_id: row.auteur_id,
        auteur_email: row.auteur_email,
        action: row.action,
        cible_type: row.cible_type,
        cible_id: row.cible_id,
        avant: row.avant ?? null,
        apres: row.apres ?? null,
        resultat: row.resultat,
        operation_id: row.operation_id,
        ip: row.ip,
        user_agent: row.user_agent,
        hash_precedent: row.hash_precedent,
      }),
    )
    .digest('hex');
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

/** Vérifie une suite d'entrées consécutives : chaînage (`hash_precedent`) puis recalcul de l'empreinte. `anchor` : empreinte attendue avant la première entrée. */
export function verifyEntries(
  rows: AuditRow[],
  anchor = '0'.repeat(64),
): { valide: boolean; total: number; invalide_a?: number } {
  let previous = anchor;
  for (const [index, row] of rows.entries()) {
    if (row.hash_precedent !== previous || !matchesStoredHash(row))
      return { valide: false, total: rows.length, invalide_a: index + 1 };
    previous = row.hash;
  }
  return { valide: true, total: rows.length };
}
