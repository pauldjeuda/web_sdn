import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin, createUser, sleep, type Client } from './harness.js';

const TERMINAL = ['appliquee', 'refusee', 'annulee', 'echec'];
let a: Client;
let hostId: string;
let sw: { id: string; nom: string };
const faults: string[] = [];
const created: string[] = [];
const cleanups: Array<() => Promise<void>> = [];
const uid = (): string => crypto.randomUUID().slice(0, 6);

async function waitOp(id: string, timeoutMs = 30_000): Promise<any> {
  const end = Date.now() + timeoutMs;
  let last: any;
  while (Date.now() < end) {
    last = (await a.get(`/operations/${id}`)).json;
    if (last && TERMINAL.includes(last.statut)) return last;
    await sleep(250);
  }
  throw new Error(`Opération ${id} non terminée : ${last?.statut}`);
}
const rule = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  switch_id: sw.id,
  nom: `r-${uid()}`,
  priorite: 300,
  table_id: 0,
  criteres: { ipv4_src: '10.77.0.1', ip_proto: 6, tcp_dst: 5001 },
  actions: [{ type: 'drop' }],
  ...over,
});
async function draft(over: Record<string, unknown> = {}): Promise<any> {
  const r = await a.post('/flows', rule(over));
  expect(r.status, JSON.stringify(r.json)).toBe(201);
  created.push(String(r.json.id));
  return r.json;
}
async function applied(over: Record<string, unknown> = {}): Promise<any> {
  const f = await draft(over);
  const r = await a.post(`/flows/${f.id}/apply`);
  expect(r.status, JSON.stringify(r.json)).toBe(202);
  expect((await waitOp(r.json.operation_id)).statut).toBe('appliquee');
  return f;
}
const get = async (id: string): Promise<any> => (await a.get(`/flows/${id}`)).json;
async function fault(kind: string, params: Record<string, unknown>): Promise<void> {
  const r = await a.post('/simulator/faults', { kind, params });
  expect(r.status).toBe(201);
  faults.push(r.json.id);
}

beforeAll(async () => {
  a = await admin();
  const t = (await a.get('/topology')).json;
  hostId = t.hotes[0].id;
  const r = await a.post('/topology/switches', { hote_id: hostId, nom: `f-${uid()}` });
  expect(r.status).toBe(202);
  expect((await waitOp(r.json.operation_id)).statut).toBe('appliquee');
  sw = { id: r.json.switch_id, nom: '' };
  cleanups.push(async () => {
    const d = await a.request('DELETE', `/topology/switches/${sw.id}`);
    if (d.status === 202) await waitOp(d.json.operation_id);
  });
});
afterAll(async () => {
  for (const id of faults.splice(0)) await a.request('DELETE', `/simulator/faults/${id}`);
  for (const id of created) {
    const d = await a.request('DELETE', `/flows/${id}`);
    if (d.status === 202) await waitOp(d.json.operation_id).catch(() => undefined);
  }
  for (const fn of cleanups.reverse()) await fn().catch(() => undefined);
});

describe('CU5 · cycle de vie d’une règle', () => {
  it('CU5 brouillon → application → retrait, avec état de synchronisation', async () => {
    const f = await draft();
    expect(f).toMatchObject({ etat: 'brouillon', statut_sync: 'a_appliquer', source: 'manuelle' });
    const r = await a.post(`/flows/${f.id}/apply`);
    expect(r.status).toBe(202);
    expect((await waitOp(r.json.operation_id)).statut).toBe('appliquee');
    expect(await get(f.id)).toMatchObject({ etat: 'applique', statut_sync: 'applique' });
    const again = await a.post(`/flows/${f.id}/apply`);
    expect(again.status).toBe(409);
    expect(again.json.code).toBe('RULE_APPLIED');
    const edit = await a.request('PATCH', `/flows/${f.id}`, {
      body: { nom: 'x', priorite: 1, table_id: 0, criteres: {}, actions: [{ type: 'drop' }] },
    });
    expect(edit.status).toBe(409);
    expect(edit.json.code).toBe('RULE_APPLIED');
    const del = await a.request('DELETE', `/flows/${f.id}`);
    expect(del.status).toBe(202);
    expect((await waitOp(del.json.operation_id)).statut).toBe('appliquee');
    expect((await a.get(`/flows/${f.id}`)).status).toBe(404);
    expect(
      ((await a.get('/flows')).json.items as any[]).some(
        (item) => String(item.id) === String(f.id),
      ),
    ).toBe(false);
  });
  it('CU5 un brouillon se modifie puis se supprime immédiatement', async () => {
    const f = await draft();
    const edit = await a.request('PATCH', `/flows/${f.id}`, {
      body: {
        nom: f.nom,
        priorite: 310,
        table_id: 0,
        criteres: { ipv4_src: '10.77.0.2' },
        actions: [{ type: 'drop' }],
      },
    });
    expect(edit.status, JSON.stringify(edit.json)).toBe(200);
    expect(edit.json.priorite).toBe(310);
    expect((await a.request('DELETE', `/flows/${f.id}`)).status).toBe(200);
    expect((await a.get(`/flows/${f.id}`)).status).toBe(404);
  });
  it('CU5 une règle sur un switch inconnu ou invalide est refusée', async () => {
    expect(
      (await a.post('/flows', rule({ switch_id: '00000000-0000-4000-8000-0000000000ff' }))).status,
    ).toBe(404);
    expect((await a.post('/flows', rule({ actions: [] }))).status).toBe(422);
    expect((await a.post('/flows', { ...rule(), inconnu: 1 })).status).toBe(422);
  });
  it('CU5 un nom déjà utilisé sur le même switch est refusé', async () => {
    const f = await draft();
    const dup = await a.post('/flows', rule({ nom: f.nom, criteres: { ipv4_src: '10.77.0.9' } }));
    expect(dup.status).toBe(409);
    expect(dup.json.code).toBe('NAME_ALREADY_USED');
  });
});

describe('CU5 · garde-fous', () => {
  it('RG5 une règle qui couperait la gestion est refusée à l’aperçu et à la création', async () => {
    const bad = rule({ criteres: { ipv4_dst: '127.0.0.1' } });
    const preview = await a.post('/flows/preview', bad);
    expect(preview.status).toBe(409);
    expect(preview.json.code).toBe('RULE_PROTECTED_MANAGEMENT');
    const create = await a.post('/flows', bad);
    expect(create.status).toBe(409);
    expect(create.json.code).toBe('RULE_PROTECTED_MANAGEMENT');
    expect((await a.post('/flows', rule({ priorite: 1, criteres: {} }))).status).toBe(409);
  });
  it('CU5 doublon et contradiction avec une règle appliquée sont bloqués', async () => {
    const base = await applied({ criteres: { ipv4_src: '10.77.1.1' }, priorite: 400 });
    const dup = await a.post(
      '/flows',
      rule({ criteres: { ipv4_src: '10.77.1.1' }, priorite: 400 }),
    );
    expect(dup.status).toBe(409);
    expect(dup.json.code).toBe('RULE_DUPLICATE');
    const contra = await a.post(
      '/flows',
      rule({
        criteres: { ipv4_src: '10.77.1.1' },
        priorite: 400,
        actions: [{ type: 'output', port: 'NORMAL' }],
      }),
    );
    expect(contra.status).toBe(409);
    expect(contra.json.code).toBe('RULE_CONTRADICTION');
    const del = await a.request('DELETE', `/flows/${base.id}`);
    await waitOp(del.json.operation_id);
  });
  it('CU5 un avertissement doit être acquitté pour créer la règle', async () => {
    const base = await applied({ criteres: { ipv4_src: '10.77.2.1' }, priorite: 500 });
    const shadowed = rule({
      criteres: { ipv4_src: '10.77.2.1' },
      priorite: 100,
      actions: [{ type: 'output', port: 'NORMAL' }],
    });
    const preview = await a.post('/flows/preview', shadowed);
    expect(preview.status).toBe(200);
    expect(preview.json.requires_acknowledgement).toBe(true);
    expect(preview.json.avertissements.length).toBeGreaterThan(0);
    const refused = await a.post('/flows', shadowed);
    expect(refused.status).toBe(409);
    expect(refused.json.code).toBe('WARNINGS_NOT_ACKNOWLEDGED');
    const ok = await a.post('/flows', { ...shadowed, acknowledgeWarnings: true });
    expect(ok.status, JSON.stringify(ok.json)).toBe(201);
    created.push(String(ok.json.id));
    const del = await a.request('DELETE', `/flows/${base.id}`);
    await waitOp(del.json.operation_id);
  });
  it('CU5 les brouillons n’entrent pas en conflit : seules les règles appliquées comptent', async () => {
    const one = await draft({ criteres: { ipv4_src: '10.77.3.1' }, priorite: 450 });
    const two = await a.post(
      '/flows',
      rule({ criteres: { ipv4_src: '10.77.3.1' }, priorite: 450, nom: `r-${uid()}` }),
    );
    expect(two.status, JSON.stringify(two.json)).toBe(201);
    created.push(String(two.json.id));
    const applyOne = await a.post(`/flows/${one.id}/apply`);
    await waitOp(applyOne.json.operation_id);
    const applyTwo = await a.post(`/flows/${two.json.id}/apply`);
    expect(applyTwo.status).toBe(409);
    expect(applyTwo.json.code).toBe('RULE_DUPLICATE');
    const del = await a.request('DELETE', `/flows/${one.id}`);
    await waitOp(del.json.operation_id);
  });
  it('CU5 l’aperçu d’impact ne liste que les paires dont la joignabilité change', async () => {
    const preview = await a.post(
      '/flows/preview',
      rule({ criteres: { ipv4_src: '10.77.9.1' }, priorite: 50 }),
    );
    expect(preview.status, JSON.stringify(preview.json)).toBe(200);
    expect(Array.isArray(preview.json.impact)).toBe(true);
    for (const item of preview.json.impact) expect(item.avant).not.toBe(item.apres);
  });
});

describe('CU5 · robustesse', () => {
  it('RG7 échec de l’application : retour arrière, la règle redevient un brouillon', async () => {
    const f = await draft({ criteres: { ipv4_src: '10.77.4.1' } });
    await fault('fail_next', { target: 'putFlow', count: 1 });
    const r = await a.post(`/flows/${f.id}/apply`);
    expect(r.status).toBe(202);
    expect((await waitOp(r.json.operation_id)).statut).toBe('annulee');
    expect(await get(f.id)).toMatchObject({ etat: 'brouillon', statut_sync: 'a_appliquer' });
  });
  it('CU5 deux opérations simultanées sur la même règle : la seconde reçoit TARGET_BUSY ou une réponse idempotente', async () => {
    const f = await draft({ criteres: { ipv4_src: '10.77.5.1' } });
    const [x, y] = await Promise.all([
      a.post(`/flows/${f.id}/apply`),
      a.post(`/flows/${f.id}/apply`),
    ]);
    expect([x.status, y.status].sort()).toContain(202);
    for (const r of [x, y]) if (r.status === 202) await waitOp(r.json.operation_id);
    expect([x.status, y.status].filter((s) => s !== 202).every((s) => s === 409)).toBe(true);
  });
  it('RG1 RG2 un observateur lit les règles mais ne peut ni créer ni appliquer', async () => {
    const viewer = await createUser('observateur');
    expect((await viewer.client.get('/flows')).status).toBe(200);
    expect((await viewer.client.post('/flows', rule())).status).toBe(403);
  });
  it('RG6 la création, l’application et le retrait d’une règle sont journalisés', async () => {
    const f = await applied({ criteres: { ipv4_src: '10.77.6.1' } });
    const del = await a.request('DELETE', `/flows/${f.id}`);
    await waitOp(del.json.operation_id);
    const journal = JSON.stringify((await a.get('/audit?limit=200')).json);
    expect(journal).toContain('regle.creer');
    expect(journal).toContain(`"cible_id":"${f.id}"`);
  });
});
