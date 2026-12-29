import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin, createUser, sleep, type Client } from './harness.js';

const TERMINAL = ['appliquee', 'refusee', 'annulee', 'echec'];
let a: Client;
let hostId: string;
let sw: string;
let sw2: string;
const cleanups: Array<() => Promise<void>> = [];
const instances: string[] = [];
const uid = (): string => crypto.randomUUID().slice(0, 6);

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
const topology = async (): Promise<any> => (await a.get('/topology')).json;
const machineOf = async (id: string): Promise<any> =>
  (await topology()).machines.find((m: any) => m.id === id);
const probe = async (src: string, dst: string): Promise<boolean> =>
  (await a.get(`/connectivity/probe?src=${src}&dst=${dst}`)).json.allowed;
async function rollback(opId: string, cascade?: boolean): Promise<any> {
  const r = await a.post(`/operations/${opId}/rollback`, cascade === undefined ? {} : { cascade });
  return r;
}
async function undo(opId: string, cascade?: boolean): Promise<any> {
  const r = await rollback(opId, cascade);
  expect(r.status, JSON.stringify(r.json)).toBe(202);
  const op = await waitOp(r.json.operation_id);
  expect(op.statut, JSON.stringify(op.erreur)).toBe('appliquee');
  return op;
}
const newSwitch = async (nom = `r-${uid()}`): Promise<any> =>
  ok(a.post('/topology/switches', { hote_id: hostId, nom })).then((r) => ({ ...r, nom }));
const newMachine = async (switchId: string): Promise<any> =>
  ok(
    a.post('/topology/machines', {
      hote_id: hostId,
      switch_id: switchId,
      nom: `rm-${uid()}`,
      vcpu: 1,
      memoire_mo: 512,
      disque_go: 5,
      image: 'debian-12',
    }),
  );
const opById = async (id: string): Promise<any> => (await a.get(`/operations/${id}`)).json;

beforeAll(async () => {
  a = await admin();
  hostId = (await topology()).hotes[0].id;
  const s1 = await newSwitch();
  sw = s1.switch_id;
  const s2 = await newSwitch();
  sw2 = s2.switch_id;
  cleanups.push(async () => {
    for (const id of [sw, sw2]) {
      const d = await a.request('DELETE', `/topology/switches/${id}`);
      if (d.status === 202) await waitOp(d.json.operation_id);
    }
  });
}, 90_000);
afterAll(async () => {
  for (const id of instances) {
    const d = await a.request('DELETE', `/policies/instances/${id}`);
    if (d.status === 202) await waitOp(d.json.operation_id).catch(() => undefined);
  }
  for (const fn of cleanups.reverse()) await fn().catch(() => undefined);
}, 90_000);

describe('CU7 · retour arrière des opérations de topologie', () => {
  it('CU7 annuler la création d’une machine, avec aperçu puis cascade sur l’arrêt qui l’a suivie', async () => {
    const created = await newMachine(sw);
    const id = created.machine_id;
    const stop = await ok(a.post(`/topology/machines/${id}/stop`));
    const preview = (await a.get(`/operations/${created.operation_id}/rollback-preview`)).json;
    expect(preview.cascade_requise).toBe(true);
    expect(preview.plan.map((s: any) => s.operation_id)).toEqual([
      stop.operation_id,
      created.operation_id,
    ]);
    const refused = await rollback(created.operation_id);
    expect(refused.status).toBe(409);
    expect(refused.json.code).toBe('DEPENDENT_OPERATIONS');
    const done = await undo(created.operation_id, true);
    expect(done.etapes.length).toBeGreaterThan(0);
    expect(await machineOf(id)).toBeUndefined();
    expect((await opById(stop.operation_id)).annulee_par_id).toBe(done.id);
    expect((await opById(created.operation_id)).annulee_par_id).toBe(done.id);
    const again = await rollback(created.operation_id, true);
    expect(again.status).toBe(409);
    expect(again.json.code).toBe('OPERATION_NOT_ROLLBACKABLE');
  });
  it('CU7 annuler un arrêt redémarre la machine, annuler une suppression la restaure', async () => {
    const created = await newMachine(sw);
    const id = created.machine_id;
    cleanups.push(async () => {
      const d = await a.request('DELETE', `/topology/machines/${id}`);
      if (d.status === 202) await waitOp(d.json.operation_id);
    });
    const stop = await ok(a.post(`/topology/machines/${id}/stop`));
    expect((await machineOf(id)).etat).toBe('arretee');
    await undo(stop.operation_id);
    expect((await machineOf(id)).etat).toBe('demarree');
    const del = await ok(a.request('DELETE', `/topology/machines/${id}`));
    expect(await machineOf(id)).toBeUndefined();
    await undo(del.operation_id);
    const back = await machineOf(id);
    expect(back).toMatchObject({ etat: 'demarree' });
    const sim = (await a.get('/connectivity/probe?src=' + id + '&dst=vm3')).json;
    expect(sim.reason).not.toBe('UNKNOWN_MACHINE');
  });
  it('CU7 annuler une modification de ressources rétablit les valeurs précédentes', async () => {
    const created = await newMachine(sw);
    const id = created.machine_id;
    cleanups.push(async () => {
      const d = await a.request('DELETE', `/topology/machines/${id}`);
      if (d.status === 202) await waitOp(d.json.operation_id);
    });
    await ok(a.post(`/topology/machines/${id}/stop`));
    const edit = await ok(
      a.request('PATCH', `/topology/machines/${id}`, { body: { vcpu: 2, memoire_mo: 1024 } }),
    );
    expect(await machineOf(id)).toMatchObject({ vcpu: 2, memoire_mo: 1024 });
    await undo(edit.operation_id);
    expect(await machineOf(id)).toMatchObject({ vcpu: 1, memoire_mo: 512 });
  });
  it('CU7 annuler un lien créé puis un lien supprimé ; annuler un switch supprimé le recrée', async () => {
    const link = await ok(a.post('/topology/links', { a_id: sw, b_id: sw2 }));
    await undo(link.operation_id);
    expect((await topology()).liens.some((l: any) => l.id === link.lien_id)).toBe(false);
    const again = await ok(a.post('/topology/links', { a_id: sw, b_id: sw2 }));
    const unlink = await ok(a.request('DELETE', `/topology/links/${again.lien_id}`));
    await undo(unlink.operation_id);
    expect(
      (await topology()).liens.some((l: any) => l.id === again.lien_id && l.etat === 'actif'),
    ).toBe(true);
    await ok(a.request('DELETE', `/topology/links/${again.lien_id}`));
    const temp = await newSwitch();
    const gone = await ok(a.request('DELETE', `/topology/switches/${temp.switch_id}`));
    expect((await topology()).switches.some((s: any) => s.id === temp.switch_id)).toBe(false);
    await undo(gone.operation_id);
    expect((await topology()).switches.find((s: any) => s.id === temp.switch_id)).toMatchObject({
      nom: temp.nom,
      etat: 'actif',
    });
    await ok(a.request('DELETE', `/topology/switches/${temp.switch_id}`));
  });
  it('CU7 annuler la suppression d’un switch dont le nom est repris est refusé sans rien changer', async () => {
    const first = await newSwitch();
    const gone = await ok(a.request('DELETE', `/topology/switches/${first.switch_id}`));
    const second = await newSwitch(first.nom);
    const r = await rollback(gone.operation_id);
    expect(r.status).toBe(202);
    const op = await waitOp(r.json.operation_id);
    expect(['echec', 'annulee', 'refusee']).toContain(op.statut);
    expect(JSON.stringify(op.erreur)).toContain('ROLLBACK_NAME_TAKEN');
    expect((await topology()).switches.some((s: any) => s.id === first.switch_id)).toBe(false);
    expect((await topology()).switches.some((s: any) => s.id === second.switch_id)).toBe(true);
    await ok(a.request('DELETE', `/topology/switches/${second.switch_id}`));
  });
});

describe('CU7 · règles et modèles', () => {
  it('CU7 annuler l’application d’une règle la remet en brouillon ; annuler son retrait la réapplique', async () => {
    const rule = {
      switch_id: sw,
      nom: `rr-${uid()}`,
      priorite: 300,
      table_id: 0,
      criteres: { ipv4_src: '10.88.0.1', ip_proto: 6, tcp_dst: 5001 },
      actions: [{ type: 'drop' }],
    };
    const f = (await a.post('/flows', rule)).json;
    const applied = await ok(a.post(`/flows/${f.id}/apply`));
    await undo(applied.operation_id);
    expect((await a.get(`/flows/${f.id}`)).json).toMatchObject({
      etat: 'brouillon',
      statut_sync: 'a_appliquer',
    });
    const again = await ok(a.post(`/flows/${f.id}/apply`));
    const removed = await ok(a.request('DELETE', `/flows/${f.id}`));
    expect((await a.get(`/flows/${f.id}`)).status).toBe(404);
    await undo(removed.operation_id);
    expect((await a.get(`/flows/${f.id}`)).json).toMatchObject({
      etat: 'applique',
      statut_sync: 'applique',
    });
    expect(again.operation_id).toBeTruthy();
    await ok(a.request('DELETE', `/flows/${f.id}`));
  });
  it('CU7 annuler un modèle appliqué rétablit la connectivité ; annuler son retrait le réapplique ; cascade entre les deux', async () => {
    const m1 = (await newMachine(sw)).machine_id;
    const m2 = (await newMachine(sw2)).machine_id;
    cleanups.push(async () => {
      for (const id of [m1, m2]) {
        const d = await a.request('DELETE', `/topology/machines/${id}`);
        if (d.status === 202) await waitOp(d.json.operation_id);
      }
    });
    const link = await ok(a.post('/topology/links', { a_id: sw, b_id: sw2 }));
    cleanups.push(async () => {
      const d = await a.request('DELETE', `/topology/links/${link.lien_id}`);
      if (d.status === 202) await waitOp(d.json.operation_id);
    });
    expect(await probe(m1, m2)).toBe(true);
    const applied = await ok(
      a.post('/policies/apply', {
        code: 'isolation',
        parametres: { machines: [m1], mode: 'totale' },
      }),
    );
    instances.push(applied.instance_id);
    expect(await probe(m1, m2)).toBe(false);
    await undo(applied.operation_id);
    expect(await probe(m1, m2)).toBe(true);
    const second = await ok(
      a.post('/policies/apply', {
        code: 'isolation',
        parametres: { machines: [m1], mode: 'totale' },
      }),
    );
    instances.push(second.instance_id);
    const removed = await ok(a.request('DELETE', `/policies/instances/${second.instance_id}`));
    expect(await probe(m1, m2)).toBe(true);
    await undo(removed.operation_id);
    expect(await probe(m1, m2)).toBe(false);
    // annuler l'application alors que son retrait (annulé) puis ré-appliqué existe : l'opération de retrait annulée ne compte plus
    const preview = (await a.get(`/operations/${second.operation_id}/rollback-preview`)).json;
    expect(preview.plan.length).toBeGreaterThanOrEqual(1);
    // cascade : retirer à nouveau puis annuler l'application → le retrait (plus récent, appliqué) doit être annulé d'abord
    const removed2 = await ok(a.request('DELETE', `/policies/instances/${second.instance_id}`));
    const need = await rollback(second.operation_id);
    expect(need.status).toBe(409);
    expect(need.json.code).toBe('DEPENDENT_OPERATIONS');
    expect(need.json.dependantes.map((d: any) => d.operation_id)).toContain(removed2.operation_id);
    await undo(second.operation_id, true);
    expect(await probe(m1, m2)).toBe(true);
  });
  it('CU7 annuler la création d’une machine concernée par un modèle retire d’abord le modèle (cascade)', async () => {
    const created = await newMachine(sw);
    const id = created.machine_id;
    const policy = await ok(
      a.post('/policies/apply', {
        code: 'limitation_debit',
        parametres: { machine: id, debit_max_kbps: 800 },
      }),
    );
    instances.push(policy.instance_id);
    const r = await rollback(created.operation_id);
    expect(r.status).toBe(409);
    expect(r.json.code).toBe('DEPENDENT_OPERATIONS');
    await undo(created.operation_id, true);
    expect(await machineOf(id)).toBeUndefined();
    expect(
      ((await a.get('/policies/instances')).json.items as any[]).some(
        (i) => i.instance_id === policy.instance_id,
      ),
    ).toBe(false);
  });
});

describe('CU7 · garde-fous', () => {
  it('CU7 une opération refusée, annulée ou de réconciliation n’est pas annulable ; une inconnue donne 404', async () => {
    expect((await a.get(`/operations/${crypto.randomUUID()}/rollback-preview`)).status).toBe(404);
    const bad = await a.post('/topology/links', { a_id: sw, b_id: sw });
    expect(bad.status).toBe(422);
    const ops = (await a.get('/operations')).json.items as any[];
    const refused = ops.find((o) => o.statut === 'refusee');
    if (refused) expect((await rollback(refused.id)).status).toBe(409);
    const recon = ops.find((o) => o.type === 'reconcilier');
    if (recon) {
      const r = await rollback(recon.id);
      expect(r.status).toBe(409);
      expect(r.json.code).toBe('OPERATION_NOT_ROLLBACKABLE');
    }
  });
  it('RG2 un observateur ne peut pas annuler ; un corps invalide est refusé', async () => {
    const viewer = await createUser('observateur');
    expect(
      (await viewer.client.post(`/operations/${crypto.randomUUID()}/rollback`, {})).status,
    ).toBe(403);
    const created = await newMachine(sw);
    cleanups.push(async () => {
      const d = await a.request('DELETE', `/topology/machines/${created.machine_id}`);
      if (d.status === 202) await waitOp(d.json.operation_id);
    });
    expect(
      (await a.post(`/operations/${created.operation_id}/rollback`, { cascade: 'oui' })).status,
    ).toBe(422);
  });
  it('RG4 un retour arrière rejoué avec la même clé d’idempotence ne crée qu’une opération', async () => {
    const created = await newMachine(sw);
    const key = `rb-${uid()}-${uid()}`;
    const first = await a.request('POST', `/operations/${created.operation_id}/rollback`, {
      body: {},
      headers: { 'idempotency-key': key },
    });
    const second = await a.request('POST', `/operations/${created.operation_id}/rollback`, {
      body: {},
      headers: { 'idempotency-key': key },
    });
    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    expect(second.json.operation_id).toBe(first.json.operation_id);
    expect((await waitOp(first.json.operation_id)).statut).toBe('appliquee');
  });
});
