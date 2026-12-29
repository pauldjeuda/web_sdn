import { describe, expect, it } from 'vitest';
import { admin, createUser, sql } from './harness.js';
import { rawRequest, BASE } from './harness.js';

describe('RG6 · journal d’audit filtrable, exportable et inviolable', () => {
  it('RG6 filtre par auteur, action, résultat, cible et période, avec pagination par curseur', async () => {
    const a = await admin();
    const user = await createUser('observateur');
    const marker = `Filtre-${crypto.randomUUID().slice(0, 6)}`;
    await a.post('/users', {
      nom: marker,
      email: `${marker.toLowerCase()}@sdn.test`,
      role: 'observateur',
    });
    const byAction = await a.get('/audit?action=user.created&limit=5');
    expect(byAction.status).toBe(200);
    expect(byAction.json.items.length).toBeGreaterThan(0);
    for (const e of byAction.json.items) expect(e.action).toMatch(/^user\.created/);
    expect(byAction.json.total).toBeGreaterThanOrEqual(byAction.json.items.length);
    const byTarget = await a.get(`/audit?cible_type=utilisateur&cible_id=${user.id}`);
    expect(byTarget.json.items.length).toBeGreaterThan(0);
    for (const e of byTarget.json.items) expect(e.cible_id).toBe(user.id);
    const refused = await a.get('/audit?resultat=refus&limit=3');
    for (const e of refused.json.items) expect(e.resultat).toBe('refus');
    const byAuthor = await a.get(`/audit?auteur=${encodeURIComponent(user.email)}`);
    for (const e of byAuthor.json.items) expect(e.auteur_email).toContain(user.email);
    const future = await a.get(
      `/audit?depuis=${encodeURIComponent(new Date(Date.now() + 86_400_000).toISOString())}`,
    );
    expect(future.json.items).toHaveLength(0);
    const page1 = await a.get('/audit?limit=2');
    expect(page1.json.items).toHaveLength(2);
    expect(page1.json.prochain_id).toBe(Number(page1.json.items[1].id));
    const page2 = await a.get(`/audit?limit=2&avant_id=${page1.json.prochain_id}`);
    expect(Number(page2.json.items[0].id)).toBeLessThan(Number(page1.json.items[1].id));
    const all = await a.get('/audit?limit=200');
    const ids = all.json.items.map((e: any) => Number(e.id));
    expect(ids).toEqual([...ids].sort((x, y) => y - x));
  });
  it('RG6 les filtres invalides sont refusés et un caractère SQL est traité comme du texte', async () => {
    const a = await admin();
    for (const q of [
      'resultat=autre',
      'depuis=pas-une-date',
      'limit=0',
      'limit=9999',
      'operation_id=xyz',
      'inconnu=1',
    ])
      expect((await a.get(`/audit?${q}`)).status, q).toBe(422);
    const injected = await a.get(`/audit?auteur=${encodeURIComponent("' OR 1=1 --")}`);
    expect(injected.status).toBe(200);
    expect(injected.json.items).toHaveLength(0);
    const wildcard = await a.get(`/audit?action=${encodeURIComponent('%')}`);
    expect(wildcard.json.items).toHaveLength(0);
  });
  it('RG6 l’export CSV est signé, protégé contre les formules, et sa signature se vérifie', async () => {
    const a = await admin();
    const evil = `=cmd|' /C calc'!A0-${crypto.randomUUID().slice(0, 4)}`;
    await a.post('/users', {
      nom: evil,
      email: `evil-${crypto.randomUUID().slice(0, 6)}@sdn.test`,
      role: 'observateur',
    });
    const exported = await a.get('/audit/export?format=csv&action=user.created');
    expect(exported.status).toBe(200);
    expect(exported.headers.get('content-type')).toContain('text/csv');
    expect(exported.headers.get('content-disposition')).toContain('journal-audit.csv');
    const signature = exported.headers.get('x-audit-signature') ?? '';
    expect(signature).toMatch(/^[0-9a-f]{64}$/);
    expect(exported.headers.get('x-audit-signature-algorithm')).toBe('HMAC-SHA256');
    const lines = exported.text.trim().split('\n');
    expect(lines[0]).toBe(
      'id,horodatage,auteur_email,action,cible_type,cible_id,resultat,operation_id,ip,user_agent,avant,apres,hash_precedent,hash',
    );
    expect(lines.length - 1).toBe(Number(exported.headers.get('x-audit-total')));
    const ok = await a.post('/audit/export/verify', { contenu: exported.text, signature });
    expect(ok.json.valide).toBe(true);
    const tampered = await a.post('/audit/export/verify', {
      contenu: exported.text.replace('user.created', 'user.deleted'),
      signature,
    });
    expect(tampered.json.valide).toBe(false);
    expect(
      (await a.post('/audit/export/verify', { contenu: exported.text, signature: 'abc' })).status,
    ).toBe(422);
  });
  it('RG6 l’export JSON contient la plage, l’état de la chaîne et une signature valide ; l’export est lui-même journalisé', async () => {
    const a = await admin();
    const exported = await a.get('/audit/export?format=json&action=user.');
    expect(exported.status).toBe(200);
    expect(exported.json.meta.total).toBe(exported.json.entrees.length);
    expect(exported.json.meta.chaine.valide).toBe(true);
    expect(exported.json.meta.filtres.action).toBe('user.');
    const ids = exported.json.entrees.map((e: any) => e.id);
    expect(ids).toEqual([...ids].sort((x: number, y: number) => x - y));
    expect(
      (
        await a.post('/audit/export/verify', {
          contenu: exported.text,
          signature: exported.headers.get('x-audit-signature'),
        })
      ).json.valide,
    ).toBe(true);
    const logged = await a.get('/audit?action=audit.export&limit=1');
    expect(logged.json.items[0].action).toBe('audit.export');
    expect(logged.json.items[0].apres.format).toBe('json');
    expect((await a.get('/audit/export?format=xml')).status).toBe(422);
  });
  it('RG6 le journal est en ajout seul : modification et suppression refusées par la base, chaîne vérifiée valide', async () => {
    const a = await admin();
    await expect(
      sql('UPDATE journal_audit SET action = ? ORDER BY id DESC LIMIT 1', ['falsifie']),
    ).rejects.toThrow(/append-only|denied/);
    await expect(sql('DELETE FROM journal_audit ORDER BY id DESC LIMIT 1')).rejects.toThrow(
      /append-only|denied/,
    );
    await expect(sql('TRUNCATE TABLE journal_audit')).rejects.toThrow();
    const verify = await a.get('/audit/verify');
    expect(verify.json.valide).toBe(true);
    expect(verify.json.total).toBeGreaterThan(0);
  });
  it('RG2 un observateur n’accède pas au journal ni aux comptes, un anonyme non plus', async () => {
    const viewer = await createUser('observateur');
    for (const path of ['/audit', '/audit/verify', '/audit/export', '/users'])
      expect((await viewer.client.get(path)).status, path).toBe(403);
    const anonymous = await rawRequest(`${BASE}/api/v1/audit`);
    expect([401, 403]).toContain(anonymous.status);
  });
});
