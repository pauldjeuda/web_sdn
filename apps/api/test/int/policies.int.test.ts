import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin, createUser, sleep, type Client } from './harness.js';

const TERMINAL = ['appliquee', 'refusee', 'annulee', 'echec'];
let a: Client;
let hostId: string;
let sw1: string;
let sw2: string;
let m1: string;
let m2: string;
let m3: string;
let m4: string;
const faults: string[] = [];
const instances: string[] = [];
const cleanups: Array<() => Promise<void>> = [];
const uid = (): string => crypto.randomUUID().slice(0, 6);

async function waitOp(id: string, timeoutMs = 40_000): Promise<any> {
  const end = Date.now() + timeoutMs;
  let last: any;
  while (Date.now() < end) {
    last = (await a.get(`/operations/${id}`)).json;
    if (last && TERMINAL.includes(last.statut)) return last;
    await sleep(250);
  }
  throw new Error(`Opération ${id} non terminée : ${last?.statut}`);
}
async function makeSwitch(): Promise<string> {
  const r = await a.post('/topology/switches', { hote_id: hostId, nom: `p-${uid()}` });
  expect(r.status).toBe(202);
  expect((await waitOp(r.json.operation_id)).statut).toBe('appliquee');
  cleanups.push(async () => {
    const d = await a.request('DELETE', `/topology/switches/${r.json.switch_id}`);
    if (d.status === 202) await waitOp(d.json.operation_id);
  });
  return r.json.switch_id;
}
async function makeMachine(switchId: string): Promise<string> {
  const r = await a.post('/topology/machines', {
    hote_id: hostId,
    switch_id: switchId,
    nom: `pm-${uid()}`,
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
  return r.json.machine_id;
}
const probe = async (src: string, dst: string, extra = ''): Promise<boolean> =>
  (await a.get(`/connectivity/probe?src=${src}&dst=${dst}${extra}`)).json.allowed;
async function apply(body: unknown): Promise<any> {
  const r = await a.post('/policies/apply', body);
  expect(r.status, JSON.stringify(r.json)).toBe(202);
  instances.push(r.json.instance_id);
  const op = await waitOp(r.json.operation_id);
  expect(op.statut, JSON.stringify(op.erreur)).toBe('appliquee');
  return r.json;
}
async function retire(instanceId: string): Promise<void> {
  const r = await a.request('DELETE', `/policies/instances/${instanceId}`);
  expect(r.status, JSON.stringify(r.json)).toBe(202);
  expect((await waitOp(r.json.operation_id)).statut).toBe('appliquee');
}
async function fault(kind: string, params: Record<string, unknown>): Promise<void> {
  const r = await a.post('/simulator/faults', { kind, params });
  expect(r.status).toBe(201);
  faults.push(r.json.id);
}

beforeAll(async () => {
  a = await admin();
  hostId = (await a.get('/topology')).json.hotes[0].id;
  sw1 = await makeSwitch();
  sw2 = await makeSwitch();
  const l = await a.post('/topology/links', { a_id: sw1, b_id: sw2 });
  expect(l.status, JSON.stringify(l.json)).toBe(202);
  expect((await waitOp(l.json.operation_id)).statut).toBe('appliquee');
  cleanups.push(async () => {
    const d = await a.request('DELETE', `/topology/links/${l.json.lien_id}`);
    if (d.status === 202) await waitOp(d.json.operation_id);
  });
  [m1, m2, m3, m4] = [
    await makeMachine(sw1),
    await makeMachine(sw2),
    await makeMachine(sw1),
    await makeMachine(sw2),
  ] as [string, string, string, string];
}, 120_000);
afterAll(async () => {
  for (const id of faults.splice(0)) await a.request('DELETE', `/simulator/faults/${id}`);
  for (const id of instances) {
    const d = await a.request('DELETE', `/policies/instances/${id}`);
    if (d.status === 202) await waitOp(d.json.operation_id).catch(() => undefined);
  }
  for (const fn of cleanups.reverse()) await fn().catch(() => undefined);
}, 120_000);

describe('CU6 · catalogue', () => {
  it('CU6 le catalogue est lu dans modeles_politiques avec le schéma des paramètres', async () => {
    const r = await a.get('/policies/templates');
    expect(r.status).toBe(200);
    expect(r.json.items.map((item: any) => item.code).sort()).toEqual([
      'isolation',
      'limitation_debit',
      'pare_feu_simple',
    ]);
    for (const item of r.json.items)
      expect(item.schema_parametres.champs.length).toBeGreaterThan(0);
  });
});

describe('CU6 · isolation', () => {
  it('CU6 isolation de groupe à travers deux switchs, puis retrait', async () => {
    expect(await probe(m1, m2)).toBe(true);
    const created = await apply({
      code: 'isolation',
      parametres: { machines: [m1, m2], mode: 'groupe' },
    });
    expect(await probe(m1, m2)).toBe(true);
    expect(await probe(m2, m1)).toBe(true);
    expect(await probe(m1, m3)).toBe(false);
    expect(await probe(m4, m2)).toBe(false);
    expect(await probe(m3, m4)).toBe(true);
    const list = (await a.get('/policies/instances')).json;
    expect(
      list.items.some(
        (item: any) => item.instance_id === created.instance_id && item.code === 'isolation',
      ),
    ).toBe(true);
    await retire(created.instance_id);
    expect(await probe(m1, m3)).toBe(true);
    expect(await probe(m4, m2)).toBe(true);
    expect(
      ((await a.get('/policies/instances')).json.items as any[]).some(
        (item) => item.instance_id === created.instance_id,
      ),
    ).toBe(false);
    expect((await a.request('DELETE', `/policies/instances/${created.instance_id}`)).status).toBe(
      404,
    );
  });
  it('CU6 appliquer deux fois le même modèle est refusé (doublon)', async () => {
    const created = await apply({
      code: 'isolation',
      parametres: { machines: [m3], mode: 'totale' },
    });
    expect(await probe(m3, m4)).toBe(false);
    const again = await a.post('/policies/apply', {
      code: 'isolation',
      parametres: { machines: [m3], mode: 'totale' },
    });
    expect(again.status).toBe(409);
    expect(again.json.code).toBe('RULE_DUPLICATE');
    await retire(created.instance_id);
  });
  it('RG7 échec en cours d’application : tout est annulé, rien ne reste', async () => {
    await fault('fail_next', { target: 'putFlow', count: 1 });
    const r = await a.post('/policies/apply', {
      code: 'isolation',
      parametres: { machines: [m4], mode: 'totale' },
    });
    expect(r.status).toBe(202);
    expect((await waitOp(r.json.operation_id)).statut).toBe('annulee');
    expect(await probe(m4, m1)).toBe(true);
    expect(
      ((await a.get('/policies/instances')).json.items as any[]).some(
        (item) => item.instance_id === r.json.instance_id,
      ),
    ).toBe(false);
  });
});

describe('CU6 · pare-feu simple', () => {
  it('CU6 par défaut bloquer + exception TCP 80, vérifié par sonde, puis retrait', async () => {
    const created = await apply({
      code: 'pare_feu_simple',
      parametres: {
        machine: m2,
        politique_defaut: 'bloquer',
        regles: [{ sens: 'entrant', protocole: 'tcp', port: 80, action: 'autoriser' }],
      },
    });
    expect(await probe(m1, m2, '&proto=6&port=80')).toBe(true);
    expect(await probe(m1, m2, '&proto=6&port=22')).toBe(false);
    expect(await probe(m1, m3, '&proto=6&port=22')).toBe(true);
    await retire(created.instance_id);
    expect(await probe(m1, m2, '&proto=6&port=22')).toBe(true);
  });
  it('RG5 un pare-feu qui bloquerait un port de gestion est refusé à l’aperçu et à l’application', async () => {
    const body = {
      code: 'pare_feu_simple',
      parametres: {
        machine: m2,
        politique_defaut: 'autoriser',
        regles: [{ sens: 'entrant', protocole: 'tcp', port: 22, action: 'bloquer' }],
      },
    };
    const preview = await a.post('/policies/preview', body);
    expect(preview.status).toBe(200);
    expect(preview.json.violations[0].code).toBe('RULE_PROTECTED_MANAGEMENT');
    const r = await a.post('/policies/apply', body);
    expect(r.status).toBe(409);
    expect(r.json.code).toBe('RULE_PROTECTED_MANAGEMENT');
  });
  it('CU6 paramètres invalides : port sans protocole TCP/UDP, CIDR illisible, champ inconnu', async () => {
    const bad = (regle: unknown): Promise<any> =>
      a.post('/policies/preview', {
        code: 'pare_feu_simple',
        parametres: { machine: m2, politique_defaut: 'autoriser', regles: [regle] },
      });
    expect(
      (await bad({ sens: 'entrant', protocole: 'icmp', port: 80, action: 'bloquer' })).status,
    ).toBe(422);
    expect(
      (
        await bad({
          sens: 'entrant',
          protocole: 'tcp',
          distant_cidr: 'pas-une-ip',
          action: 'bloquer',
        })
      ).status,
    ).toBe(422);
    expect(
      (await bad({ sens: 'entrant', protocole: 'tcp', action: 'bloquer', inconnu: 1 })).status,
    ).toBe(422);
  });
});

describe('CU6 · limitation de débit', () => {
  it('CU6 deux limitations sur le même switch reçoivent des meters distincts, retirés avec le modèle', async () => {
    const first = await apply({
      code: 'limitation_debit',
      parametres: { machine: m1, debit_max_kbps: 2000, sens: 'les_deux' },
    });
    // La limite de la source l'emporte sur celle de la destination : l'API le signale en avertissement à acquitter.
    const warn = await a.post('/policies/apply', {
      code: 'limitation_debit',
      parametres: { machine: m3, debit_max_kbps: 500, sens: 'sortant' },
    });
    expect(warn.status).toBe(409);
    expect(warn.json.code).toBe('WARNINGS_NOT_ACKNOWLEDGED');
    const second = await apply({
      code: 'limitation_debit',
      parametres: { machine: m3, debit_max_kbps: 500, sens: 'sortant' },
      acknowledgeWarnings: true,
    });
    const items = (await a.get('/policies/instances')).json.items as any[];
    const meterOf = (instance: string): any =>
      items.find((item) => item.instance_id === instance).meters[0];
    expect(meterOf(first.instance_id).rate_kbps).toBe(2000);
    expect(meterOf(second.instance_id).rate_kbps).toBe(500);
    expect(meterOf(first.instance_id).meter_id).not.toBe(meterOf(second.instance_id).meter_id);
    expect(await probe(m1, m2)).toBe(true);
    await retire(first.instance_id);
    await retire(second.instance_id);
  });
  it('CU6 un débit hors bornes est refusé', async () => {
    expect(
      (
        await a.post('/policies/preview', {
          code: 'limitation_debit',
          parametres: { machine: m1, debit_max_kbps: 10, sens: 'entrant' },
        })
      ).status,
    ).toBe(422);
  });
  it('RG4 le retour arrière d’un modèle de débit supprime règles et meter', async () => {
    const created = await apply({
      code: 'limitation_debit',
      parametres: { machine: m2, debit_max_kbps: 1000 },
    });
    const op = (await a.get(`/operations?limit=100`)).json.items.find(
      (item: any) => item.cible_id === created.instance_id,
    );
    const rb = await a.post(`/operations/${op.id}/rollback`);
    expect(rb.status, JSON.stringify(rb.json)).toBe(202);
    expect((await waitOp(rb.json.operation_id)).statut).toBe('appliquee');
    expect(
      ((await a.get('/policies/instances')).json.items as any[]).some(
        (item) => item.instance_id === created.instance_id,
      ),
    ).toBe(false);
  });
});

describe('CU6 · droits', () => {
  it('RG1 RG2 un observateur lit le catalogue mais ne peut pas appliquer ni retirer', async () => {
    const viewer = await createUser('observateur');
    expect((await viewer.client.get('/policies/templates')).status).toBe(200);
    expect(
      (
        await viewer.client.post('/policies/apply', {
          code: 'isolation',
          parametres: { machines: [m1], mode: 'totale' },
        })
      ).status,
    ).toBe(403);
    expect(
      (await viewer.client.request('DELETE', `/policies/instances/${crypto.randomUUID()}`)).status,
    ).toBe(403);
  });
});
