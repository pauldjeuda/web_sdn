import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { AuditRow as AuditEntry } from './audit-chain.js';

const COLUMNS = [
  'id',
  'horodatage',
  'auteur_email',
  'action',
  'cible_type',
  'cible_id',
  'resultat',
  'operation_id',
  'ip',
  'user_agent',
  'avant',
  'apres',
  'hash_precedent',
  'hash',
] as const;
const iso = (value: Date | string): string =>
  (value instanceof Date ? value : new Date(value)).toISOString();

/** Protège contre l'injection de formules des tableurs (=, +, -, @) puis applique le quotage CSV. */
export function csvCell(value: unknown): string {
  let text =
    value === null || value === undefined
      ? ''
      : typeof value === 'object'
        ? JSON.stringify(value)
        : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
export function toCsv(rows: AuditEntry[]): string {
  const lines = [COLUMNS.join(',')];
  for (const row of rows)
    lines.push(
      COLUMNS.map((column) =>
        csvCell(
          column === 'horodatage' ? iso(row.horodatage) : (row as Record<string, unknown>)[column],
        ),
      ).join(','),
    );
  return `${lines.join('\n')}\n`;
}
export type AuditExportMeta = {
  genere_le: string;
  total: number;
  premiere_id: number | null;
  derniere_id: number | null;
  chaine: { valide: boolean; invalide_a?: number };
  filtres: Record<string, unknown>;
};
export function toJson(rows: AuditEntry[], meta: AuditExportMeta): string {
  return JSON.stringify({
    meta,
    entrees: rows.map((row) => ({ ...row, id: Number(row.id), horodatage: iso(row.horodatage) })),
  });
}
/** Clé d'export dérivée de la clé privée de session : elle n'est jamais écrite ailleurs. */
export const exportKey = (privateKeyPem: string): Buffer =>
  createHash('sha256').update(`sdn-audit-export-v1:${privateKeyPem}`).digest();
export function signExport(key: Buffer, content: string): string {
  return createHmac('sha256', key).update(content, 'utf8').digest('hex');
}
export function verifyExport(key: Buffer, content: string, signature: string): boolean {
  const expected = Buffer.from(signExport(key, content), 'hex');
  let given: Buffer;
  try {
    given = Buffer.from(signature, 'hex');
  } catch {
    return false;
  }
  return given.length === expected.length && timingSafeEqual(given, expected);
}
