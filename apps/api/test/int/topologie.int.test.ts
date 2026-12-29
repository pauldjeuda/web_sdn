import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin, createUser, openWs, sleep, sql, type Client } from './harness.js';

const TERMINAL = ['appliquee', 'refusee', 'annulee', 'echec'];
let a: Client;
let hostId: string;
let s3: { id: string; nom: string };
const faults: string[] = [];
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
const topology = async (): Promise<any> => (await a.get('/topology')).json;
async function fault(kind: string, params: Record<string, unknown>): Promise<string> {
  const r = await a.post('/simulator/faults', { kind, params });
  expect(r.status).toBe(201);
  faults.push(r.json.id);
  return r.json.id;
}
async function clearFaults(): Promise<void> {
  for (const id of faults.splice(0)) await a.request('DELETE', `/simulator/faults/${id}`);
}
async function createSwitch(nom = `t-${uid()}`): Promise<{ id: string; nom: string }> {
  const r = await a.post('/topology/switches', { hote_id: hostId, nom });
  expect(r.status, JSON.stringify(r.json)).toBe(202);
  expect((await waitOp(r.json.operation_id)).statut).toBe('appliquee');
  cleanups.push(async () => {
    const d = await a.request('DELETE', `/topology/switches/${r.json.switch_id}`);
    if (d.status === 202) await waitOp(d.json.operation_id);
  });
  return { id: r.json.switch_id, nom };
}
async function createMachine(
  switchId: string,
  nom = `m-${uid()}`,
): Promise<{ id: string; nom: string }> {
  const r = await a.post('/topology/machines', {
    hote_id: hostId,
    switch_id: switchId,
    nom,
    vcpu: 1,
    memoire_mo: 512,
    disque_go: 5,
    image: 'debian-12',
  });
  expect(r.status, JSON.stringify(r.json)).toBe(202);
  expect((await waitOp(r.json.operation_id)).statut).toBe('appliquee');
  cleanups.push(async () => {
    const d = await a.request('DELETE', `/topology/machines/${r.json.machine_id}`);
    if (d.status === 202) await waitOp(d.json.operation_id);
  });
  return { id: r.json.machine_id, nom };
}

beforeAll(async () => {
  a = await admin();
  const t = await topology();
  hostId = t.hotes[0].id;
  s3 = t.switches.find((s: any) => s.nom === 's3');
  expect(s3).toBeTruthy();
});
afterAll(async () => {
  await clearFaults();
  for (const fn of cleanups.reverse()) await fn().catch(() => undefined);
});

describe('CU4 · switchs et liens', () => {
  it('CU4 cycle complet : créer un switch, le relier, refuser doublon/boucle/suppression non vide, tout retirer', async () => {
    const sw = await createSwitch();
    const topo = await topology();
    expect(topo.switches.find((s: any) => s.id === sw.id)).toMatchObject({
      nom: sw.nom,
      etat: 'actif',
    });

    const link = await a.post('/topology/links', { a_id: sw.id, b_id: s3.id });
    expect(link.status, JSON.stringify(link.json)).toBe(202);
    expect((await waitOp(link.json.operation_id)).statut).toBe('appliquee');
    expect(
      (await topology()).liens.some((l: any) => l.id === link.json.lien_id && l.etat === 'actif'),
    ).toBe(true);

    const dup = await a.post('/topology/links', { a_id: s3.id, b_id: sw.id });
    expect(dup.status).toBe(409);
    expect(dup.json.code).toBe('LINK_EXISTS');
    const s1 = (await topology()).switches.find((s: any) => s.nom === 's1');
    const loop = await a.post('/topology/links', { a_id: sw.id, b_id: s1.id });
    expect(loop.status).toBe(409);
    expect(loop.json.code).toBe('LINK_WOULD_CREATE_LOOP');
    const self = await a.post('/topology/links', { a_id: sw.id, b_id: sw.id });
    expect(self.status).toBe(422);

    const notEmpty = await a.request('DELETE', `/topology/switches/${sw.id}`);
    expect(notEmpty.status).toBe(409);
    expect(notEmpty.json.code).toBe('SWITCH_NOT_EMPTY');
    const unlink = await a.request('DELETE', `/topology/links/${link.json.lien_id}`);
    expect(unlink.status).toBe(202);
    expect((await waitOp(unlink.json.operation_id)).statut).toBe('appliquee');
    const remove = await a.request('DELETE', `/topology/switches/${sw.id}`);
    expect(remove.status).toBe(202);
    expect((await waitOp(remove.json.operation_id)).statut).toBe('appliquee');
    expect((await topology()).switches.some((s: any) => s.id === sw.id)).toBe(false);
    // le nom libéré peut être réutilisé
    const again = await createSwitch(sw.nom);
    expect(again.nom).toBe(sw.nom);
  });
  it('CU4 un nom de switch déjà utilisé est refusé (409) et un nom invalide aussi (422)', async () => {
    const sw = await createSwitch();
    const dup = await a.post('/topology/switches', { hote_id: hostId, nom: sw.nom });
    expect(dup.status).toBe(409);
    expect(dup.json.code).toBe('NAME_ALREADY_USED');
    expect(
      (await a.post('/topology/switches', { hote_id: hostId, nom: 'Nom Invalide!' })).status,
    ).toBe(422);
  });
  it('RG7 échec de création de switch : retour arrière automatique, rien ne reste en base', async () => {
    const nom = `t-${uid()}`;
    await fault('fail_next', { target: nom, count: 1 });
    const r = await a.post('/topology/switches', { hote_id: hostId, nom });
    expect(r.status).toBe(202);
    expect((await waitOp(r.json.operation_id)).statut).toBe('annulee');
    expect((await topology()).switches.some((s: any) => s.nom === nom)).toBe(false);
    await clearFaults();
  });
});

describe('CU4 · machines', () => {
  it('CU4 créations simultanées : adresses IP et MAC toutes distinctes, puis suppression et réutilisation du nom', async () => {
    const sw = await createSwitch();
    const names = Array.from({ length: 4 }, () => `m-${uid()}`);
    const replies = await Promise.all(
      names.map((nom) =>
        a.post('/topology/machines', {
          hote_id: hostId,
          switch_id: sw.id,
          nom,
          vcpu: 1,
          memoire_mo: 512,
          disque_go: 5,
          image: 'debian-12',
        }),
      ),
    );
    for (const r of replies) expect(r.status, JSON.stringify(r.json)).toBe(202);
    for (const r of replies) expect((await waitOp(r.json.operation_id)).statut).toBe('appliquee');
    const ids = replies.map((r) => r.json.machine_id);
    const rows = await sql<{ adresse_ip: string; adresse_mac: string }>(
      'SELECT adresse_ip,adresse_mac FROM machines WHERE id IN (?) ',
      [ids],
    );
    expect(new Set(rows.map((x) => x.adresse_ip)).size).toBe(4);
    expect(new Set(rows.map((x) => x.adresse_mac)).size).toBe(4);
    for (const x of rows) expect(x.adresse_ip).toMatch(/^10\.10\.0\.1\d\d$/);
    for (const [i, id] of ids.entries()) {
      const d = await a.request('DELETE', `/topology/machines/${id}`);
      expect(d.status).toBe(202);
      expect((await waitOp(d.json.operation_id)).statut).toBe('appliquee');
      if (i === 0) {
        const reuse = await createMachine(sw.id, names[0]);
        expect(reuse.nom).toBe(names[0]);
      }
    }
    expect((await topology()).machines.filter((m: any) => ids.includes(m.id))).toHaveLength(0);
  });
  it('CU4 modifier les ressources : refusé si la machine tourne, appliqué si elle est arrêtée', async () => {
    const sw = await createSwitch();
    const m = await createMachine(sw.id);
    const running = await a.request('PATCH', `/topology/machines/${m.id}`, { body: { vcpu: 2 } });
    expect(running.status).toBe(409);
    expect(running.json.code).toBe('MACHINE_RUNNING');
    const stop = await a.post(`/topology/machines/${m.id}/stop`);
    expect((await waitOp(stop.json.operation_id)).statut).toBe('appliquee');
    const patch = await a.request('PATCH', `/topology/machines/${m.id}`, {
      body: { vcpu: 2, memoire_mo: 1024 },
    });
    expect(patch.status, JSON.stringify(patch.json)).toBe(202);
    expect((await waitOp(patch.json.operation_id)).statut).toBe('appliquee');
    expect((await topology()).machines.find((x: any) => x.id === m.id)).toMatchObject({
      vcpu: 2,
      memoire_mo: 1024,
    });
    expect((await a.request('PATCH', `/topology/machines/${m.id}`, { body: {} })).status).toBe(422);
  });
  it('CU4 rattacher une machine arrêtée à un autre switch', async () => {
    const one = await createSwitch();
    const two = await createSwitch();
    const m = await createMachine(one.id);
    expect((await a.post(`/topology/machines/${m.id}/attach`, { switch_id: two.id })).status).toBe(
      409,
    ); // elle tourne
    const stop = await a.post(`/topology/machines/${m.id}/stop`);
    await waitOp(stop.json.operation_id);
    const attach = await a.post(`/topology/machines/${m.id}/attach`, { switch_id: two.id });
    expect(attach.status, JSON.stringify(attach.json)).toBe(202);
    expect((await waitOp(attach.json.operation_id)).statut).toBe('appliquee');
    expect((await topology()).machines.find((x: any) => x.id === m.id).switch_id).toBe(two.id);
    const same = await a.post(`/topology/machines/${m.id}/attach`, { switch_id: two.id });
    expect(same.status).toBe(409);
    expect(same.json.code).toBe('ALREADY_ATTACHED');
    // le switch n'est plus supprimable tant qu'il porte la machine
    expect((await a.request('DELETE', `/topology/switches/${two.id}`)).status).toBe(409);
  });
  it('RG7 échec de suppression de machine : la machine est rétablie (annulee) et reste visible', async () => {
    const sw = await createSwitch();
    const m = await createMachine(sw.id);
    await fault('fail_next', { target: m.nom, count: 1 });
    const d = await a.request('DELETE', `/topology/machines/${m.id}`);
    expect(d.status).toBe(202);
    expect((await waitOp(d.json.operation_id)).statut).toBe('annulee');
    await clearFaults();
    expect((await topology()).machines.find((x: any) => x.id === m.id)).toBeTruthy();
  });
  it('CU4 positions : enregistrées et restituées par la topologie', async () => {
    const sw = await createSwitch();
    const r = await a.request('PUT', '/topology/positions', {
      body: { items: [{ type: 'switch', id: sw.id, x: 120.4, y: -33 }] },
    });
    expect(r.status).toBe(200);
    expect(r.json.mis_a_jour).toBe(1);
    expect((await topology()).switches.find((s: any) => s.id === sw.id).ui_position).toEqual({
      x: 120,
      y: -33,
    });
    expect((await a.request('PUT', '/topology/positions', { body: { items: [] } })).status).toBe(
      422,
    );
  });
});

describe('CU4 · console', () => {
  it('en mode simulé la console est une console factice explicite (200, pas de 409 trompeur)', async () => {
    const sw = await createSwitch();
    const m = await createMachine(sw.id);
    const r = await a.post(`/topology/machines/${m.id}/console`);
    expect(r.status).toBe(200);
    expect(r.json.mode).toBe('simulee');
    expect(r.json.message).toMatch(/factice/i);
    expect(r.json.ticket).toBeUndefined();
    const stop = await a.post(`/topology/machines/${m.id}/stop`);
    await waitOp(stop.json.operation_id);
    const off = await a.post(`/topology/machines/${m.id}/console`);
    expect(off.status).toBe(409);
    expect(off.json.code).toBe('MACHINE_NOT_RUNNING');
  });
  it('RBAC : un observateur ne peut pas ouvrir de console', async () => {
    const viewer = await createUser('observateur');
    const t = await topology();
    expect(
      (await viewer.client.post(`/topology/machines/${t.machines[0].id}/console`)).status,
    ).toBe(403);
  });
  it('le canal WebSocket de console refuse l’accès sans ticket valide, sans session ou depuis une autre origine', async () => {
    const operator = await createUser('operateur');
    const cookie = operator.client.cookieHeader;
    expect((await openWs({ path: '/ws/console', cookie })).status).toBe(401);
    expect((await openWs({ path: '/ws/console?ticket=inexistant', cookie })).status).toBe(401);
    expect((await openWs({ path: '/ws/console?ticket=x' })).status).toBe(401);
    expect(
      (await openWs({ path: '/ws/console?ticket=x', cookie, origin: 'https://evil.example' }))
        .status,
    ).toBe(403);
  });
});
