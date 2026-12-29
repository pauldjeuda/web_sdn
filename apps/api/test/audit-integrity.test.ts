import { describe, expect, it } from 'vitest';
import { hashEntry, verifyEntries, type AuditRow as AuditEntry } from '../src/audit-chain.js';
import { csvCell, exportKey, signExport, toCsv, verifyExport } from '../src/audit-export.js';

function chain(length: number): AuditEntry[] {
  const rows: AuditEntry[] = [];
  let previous = '0'.repeat(64);
  for (let i = 1; i <= length; i += 1) {
    const base = {
      horodatage: new Date(Date.UTC(2026, 11, 18, 10, 0, i)),
      auteur_id: null,
      auteur_email: `u${i}@sdn.local`,
      action: 'test.action',
      cible_type: 'utilisateur',
      cible_id: `c${i}`,
      avant: null,
      apres: { n: i },
      resultat: 'succes' as const,
      operation_id: null,
      ip: '127.0.0.1',
      user_agent: 'test',
      hash_precedent: previous,
    };
    const row = { ...base, id: i, hash: hashEntry(base) } as AuditEntry;
    rows.push(row);
    previous = row.hash;
  }
  return rows;
}

describe('RG6 intégrité du journal', () => {
  it('RG6 une chaîne intacte est valide', () => {
    expect(verifyEntries(chain(5))).toEqual({ valide: true, total: 5 });
  });
  it('RG6 la modification d’un champ est détectée à la bonne entrée', () => {
    const rows = chain(5);
    rows[2] = { ...rows[2]!, action: 'user.deleted' };
    expect(verifyEntries(rows)).toEqual({ valide: false, total: 5, invalide_a: 3 });
  });
  it('RG6 la suppression d’une entrée rompt le chaînage', () => {
    const rows = chain(5);
    rows.splice(1, 1);
    expect(verifyEntries(rows).valide).toBe(false);
    expect(verifyEntries(rows).invalide_a).toBe(2);
  });
  it('RG6 la réorganisation et l’insertion d’une entrée forgée sont détectées', () => {
    const rows = chain(4);
    const swapped = [rows[0]!, rows[2]!, rows[1]!, rows[3]!];
    expect(verifyEntries(swapped).valide).toBe(false);
    const forged = { ...rows[1]!, id: 99, apres: { n: 'forgé' } };
    expect(verifyEntries([rows[0]!, forged, rows[2]!, rows[3]!]).valide).toBe(false);
  });
  it('RG6 une plage exportée se vérifie avec l’empreinte qui la précède', () => {
    const rows = chain(6);
    const slice = rows.slice(3);
    expect(verifyEntries(slice, rows[2]!.hash).valide).toBe(true);
    expect(verifyEntries(slice).valide).toBe(false);
  });
  it('RG6 un export signé ne se vérifie plus dès qu’un octet change ou qu’une autre clé est utilisée', () => {
    const key = exportKey('cle-privee-de-test');
    const body = toCsv(chain(3));
    const signature = signExport(key, body);
    expect(verifyExport(key, body, signature)).toBe(true);
    expect(verifyExport(key, body.replace('u2@', 'u9@'), signature)).toBe(false);
    expect(verifyExport(exportKey('autre-cle'), body, signature)).toBe(false);
    expect(verifyExport(key, body, 'zz')).toBe(false);
  });
  it('RG6 le CSV neutralise les formules de tableur et protège les guillemets', () => {
    expect(csvCell('=HYPERLINK("http://x")')).toBe('"\'=HYPERLINK(""http://x"")"');
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell(null)).toBe('');
  });
});
