import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin, createUser, sleep, type Client } from './harness.js';

const TERMINAL = ['appliquee', 'refusee', 'annulee', 'echec'];
let a: Client;
let hostId: string;
const faults: string[] = [];
const cleanups: Array<() => Promise<void>> = [];
const uid = (): string => crypto.randomUUID().slice(0, 6);
const cookieOf = (id: number | string): string =>
  `0x53444E${Number(id).toString(16).padStart(10, '0')}`;

async function waitOp(id: string, timeoutMs = 60_000): Promise<any> {
  const end = Date.now() + timeoutMs;
  let last: any;
  while (Date.now() < end) {
    last = (await a.get(`/operations/${id}`)).json;
    if (last && TERMINAL.includes(last.statut)) return last;
    await sleep(250);
  }
  throw new Error(`Opération ${id} non terminée : ${last?.statut}`);
}
const ok = async (reply: Promise<any>): Promise<any> => {
  const r = await reply;
  expect(r.status, JSON.stringify(r.json)).toBe(202);
  const op = await waitOp(r.json.operation_id);
  expect(op.statut, JSON.stringify(op.erreur)).toBe('appliquee');
  return { ...r.json, op };
};
async function fault(kind: string, params: Record<string, unknown>): Promise<void> {
  const r = await a.post('/simulator/faults', { kind, params });
  expect(r.status, JSON.stringify(r.json)).toBe(201);
  faults.push(r.json.id);
}
const report = async (): Promise<any> => {
  const r = await a.post('/reconciliation/run');
  expect(r.status).toBe(202);
  return r.json.rapport;
};
const driftOf = (rapport: any, type: string, id: string): any =>
  rapport.ecarts.find((e: any) => e.type === type && e.id === String(id));
const rule = (switchId: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  switch_id: switchId,
  nom: `rc-${uid()}`,
  priorite: 300,
  table_id: 0,
  criteres: { ipv4_src: '10.66.0.1', ip_proto: 6, tcp_dst: 5001 },
  actions: [{ type: 'drop' }],
  ...over,
});
async function appliedRule(switchId: string, over: Record<string, unknown> = {}): Promise<any> {
  const f = await a.post('/flows', rule(switchId, over));
  expect(f.status, JSON.stringify(f.json)).toBe(201);
  await ok(a.post(`/flows/${f.json.id}/apply`));
  cleanups.push(async () => {
    const d = await a.request('DELETE', `/flows/${f.json.id}`);
    if (d.status === 202) await waitOp(d.json.operation_id);
  });
  return f.json;
}
async function newSwitch(): Promise<{ id: string; nom: string }> {
  const nom = `rc-${uid()}`;
  const r = await ok(a.post('/topology/switches', { hote_id: hostId, nom }));
  cleanups.push(async () => {
    const d = await a.request('DELETE', `/topology/switches/${r.switch_id}`);
    if (d.status === 202) await waitOp(d.json.operation_id);
  });
  return { id: r.switch_id, nom };
}
const fix = async (cibles?: Array<{ type: string; id: string }>): Promise<any> =>
  ok(a.post('/reconciliation/fix', cibles ? { cibles } : {}));
const flowSync = async (id: string): Promise<string> =>
  (await a.get(`/flows/${id}`)).json.statut_sync;

beforeAll(async () => {
  a = await admin();
  hostId = (await a.get('/topology')).json.hotes[0].id;
}, 60_000);
afterAll(async () => {
  for (const id of faults) await a.request('DELETE', `/simulator/faults/${id}`);
  for (const fn of cleanups.reverse()) await fn().catch(() => undefined);
}, 120_000);

describe('CU8 · réconciliation complète', () => {
  it('CU8 une règle disparue du switch est détectée (MANQUANT) puis réappliquée à la demande, une seule fois', async () => {
    const sw = await newSwitch();
    const f = await appliedRule(sw.id);
    await fault('drift_remove_flow', { switch: sw.nom, cookie: cookieOf(f.id) });
    const rapport = await report();
    const item = driftOf(rapport, 'flow', f.id);
    expect(item).toMatchObject({ kind: 'MANQUANT', corrigeable: true });
    expect(await flowSync(f.id)).toBe('ecart');
    await ok(a.post(`/flows/${f.id}/reapply`));
    expect(await flowSync(f.id)).toBe('applique');
    expect(driftOf(await report(), 'flow', f.id)).toBeUndefined();
    const again = await a.post(`/flows/${f.id}/reapply`);
    expect(again.status).toBe(409);
    expect(again.json.code).toBe('RULE_IN_SYNC');
  }, 120_000);
  it('CU8 réappliquer est refusé pour un brouillon et une règle inconnue', async () => {
    const sw = await newSwitch();
    const draft = await a.post('/flows', rule(sw.id));
    const refused = await a.post(`/flows/${draft.json.id}/reapply`);
    expect(refused.status).toBe(409);
    expect(refused.json.code).toBe('RULE_NOT_APPLIED');
    expect((await a.post('/flows/99999999/reapply')).status).toBe(404);
    await a.request('DELETE', `/flows/${draft.json.id}`);
  });
  it('CU8 une règle modifiée sur le switch est DIVERGENTE ; la correction ciblée ne touche que les écarts choisis', async () => {
    const sw = await newSwitch();
    const first = await appliedRule(sw.id, {
      criteres: { ipv4_src: '10.66.1.1', ip_proto: 6, tcp_dst: 5002 },
    });
    const second = await appliedRule(sw.id, {
      criteres: { ipv4_src: '10.66.2.1', ip_proto: 6, tcp_dst: 5003 },
    });
    await fault('drift_modify_flow', { switch: sw.nom, cookie: cookieOf(first.id) });
    await fault('drift_remove_flow', { switch: sw.nom, cookie: cookieOf(second.id) });
    const rapport = await report();
    expect(driftOf(rapport, 'flow', first.id)).toMatchObject({
      kind: 'DIVERGENT',
      corrigeable: true,
    });
    expect(driftOf(rapport, 'flow', second.id)).toMatchObject({ kind: 'MANQUANT' });
    await fix([{ type: 'flow', id: String(first.id) }]);
    const after = await report();
    expect(driftOf(after, 'flow', first.id)).toBeUndefined();
    expect(driftOf(after, 'flow', second.id)).toBeDefined();
    await fix([{ type: 'flow', id: String(second.id) }]);
    expect(driftOf(await report(), 'flow', second.id)).toBeUndefined();
  }, 150_000);
  it('CU8 un flux géré sans règle voulue (SUPPLEMENTAIRE) est retiré ; un flux étranger (NON_GERE) n’est jamais touché', async () => {
    const sw = await newSwitch();
    const foreign = `0xdeadbeef${uid()
      .replace(/[^0-9a-f]/g, '0')
      .padEnd(6, '0')
      .slice(0, 6)}`;
    await fault('drift_add_managed_flow', {
      switch: sw.nom,
      rule: 777_000 + Math.floor(Math.random() * 999),
    });
    await fault('drift_add_foreign_flow', { switch: sw.nom, cookie: foreign });
    const rapport = await report();
    const extra = rapport.ecarts.find(
      (e: any) => e.type === 'flow' && e.kind === 'SUPPLEMENTAIRE' && /^0x53444e/i.test(e.id),
    );
    expect(extra?.corrigeable).toBe(true);
    const unmanaged = driftOf(rapport, 'flow', foreign);
    expect(unmanaged).toMatchObject({ kind: 'NON_GERE', corrigeable: false });
    const totalWithout = rapport.total;
    expect(rapport.ecarts.filter((e: any) => e.kind !== 'NON_GERE').length).toBe(totalWithout);
    await fix([{ type: 'flow', id: extra.id }]);
    const after = await report();
    expect(driftOf(after, 'flow', extra.id)).toBeUndefined();
    expect(driftOf(after, 'flow', foreign)?.kind).toBe('NON_GERE');
  }, 120_000);
  it('CU8 un pont disparu (MANQUANT) est recréé, puis ses règles sont réappliquées (corrections en plusieurs passes)', async () => {
    const sw = await newSwitch();
    const f = await appliedRule(sw.id);
    await fault('drift_remove_bridge', { switch: sw.nom });
    const rapport = await report();
    expect(driftOf(rapport, 'switch', sw.id)).toMatchObject({
      kind: 'MANQUANT',
      corrigeable: true,
    });
    await fix([{ type: 'switch', id: sw.id }]);
    const afterBridge = await report();
    expect(driftOf(afterBridge, 'switch', sw.id)).toBeUndefined();
    await fix();
    const final = await report();
    expect(driftOf(final, 'flow', f.id)).toBeUndefined();
    expect(await flowSync(f.id)).toBe('applique');
  }, 150_000);
  it('CU8 un lien disparu (MANQUANT) est recréé ; un lien en panne physique reste non corrigeable', async () => {
    const a1 = await newSwitch();
    const b1 = await newSwitch();
    const link = await ok(a.post('/topology/links', { a_id: a1.id, b_id: b1.id }));
    cleanups.push(async () => {
      const d = await a.request('DELETE', `/topology/links/${link.lien_id}`);
      if (d.status === 202) await waitOp(d.json.operation_id);
    });
    await fault('drift_remove_link', { link: `pa-${String(link.lien_id).slice(0, 8)}` });
    expect(driftOf(await report(), 'link', link.lien_id)).toMatchObject({
      kind: 'MANQUANT',
      corrigeable: true,
    });
    await fix([{ type: 'link', id: link.lien_id }]);
    expect(driftOf(await report(), 'link', link.lien_id)).toBeUndefined();
    await fault('link_down', { link: `pa-${String(link.lien_id).slice(0, 8)}` });
    const down = driftOf(await report(), 'link', link.lien_id);
    expect(down).toMatchObject({ kind: 'DIVERGENT', corrigeable: false });
  }, 150_000);
  it('CU8 une machine disparue de l’hôte est recréée par la correction', async () => {
    const sw = await newSwitch();
    const nom = `rm-${uid()}`;
    const m = await ok(
      a.post('/topology/machines', {
        hote_id: hostId,
        switch_id: sw.id,
        nom,
        vcpu: 1,
        memoire_mo: 512,
        disque_go: 5,
        image: 'debian-12',
      }),
    );
    cleanups.push(async () => {
      const d = await a.request('DELETE', `/topology/machines/${m.machine_id}`);
      if (d.status === 202) await waitOp(d.json.operation_id);
    });
    await fault('drift_remove_vm', { vm: nom });
    expect(driftOf(await report(), 'machine', m.machine_id)).toMatchObject({
      kind: 'MANQUANT',
      corrigeable: true,
    });
    await fix([{ type: 'machine', id: m.machine_id }]);
    expect(driftOf(await report(), 'machine', m.machine_id)).toBeUndefined();
  }, 150_000);
});

describe('CU8 · historique, sélection et droits', () => {
  it('CU8 l’historique des comparaisons est borné, du plus récent au plus ancien, et lisible par un observateur', async () => {
    await report();
    await report();
    const viewer = await createUser('observateur');
    const history = await viewer.client.get('/reconciliation/history?limit=5');
    expect(history.status).toBe(200);
    expect(history.json.items.length).toBeGreaterThanOrEqual(2);
    expect(history.json.items.length).toBeLessThanOrEqual(5);
    const times = history.json.items.map((i: any) => Date.parse(i.fin));
    expect(times).toEqual([...times].sort((x, y) => y - x));
    for (const i of history.json.items) {
      expect(typeof i.total).toBe('number');
      expect(i.par_type).toBeTypeOf('object');
    }
  });
  it('CU8 une sélection inconnue ou invalide est refusée ; un observateur ne corrige rien', async () => {
    const sw = await newSwitch();
    const f = await appliedRule(sw.id);
    await fault('drift_remove_flow', { switch: sw.nom, cookie: cookieOf(f.id) });
    await report();
    const unknown = await a.post('/reconciliation/fix', {
      cibles: [{ type: 'flow', id: '424242424' }],
    });
    expect(unknown.status).toBe(422);
    expect(unknown.json.code).toBe('DRIFT_NOT_FIXABLE');
    expect(
      (await a.post('/reconciliation/fix', { cibles: [{ type: 'autre', id: 'x' }] })).status,
    ).toBe(422);
    expect((await a.post('/reconciliation/fix', { cibles: [] })).status).toBe(422);
    const viewer = await createUser('observateur');
    expect((await viewer.client.post('/reconciliation/fix', {})).status).toBe(403);
    expect((await viewer.client.post(`/flows/${f.id}/reapply`, {})).status).toBe(403);
    await fix([{ type: 'flow', id: String(f.id) }]);
  }, 120_000);
});
