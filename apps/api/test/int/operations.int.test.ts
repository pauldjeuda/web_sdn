import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin, sleep, type Client } from './harness.js';

const TERMINAL = ['appliquee', 'refusee', 'annulee', 'echec'];
let a: Client;
let redis: Redis;
let machines: Record<string, { id: string; etat: string }>;
const faults: string[] = [];

async function waitOperation(id: string, timeoutMs = 25_000): Promise<any> {
  const end = Date.now() + timeoutMs;
  let last: any;
  let status = 0;
  while (Date.now() < end) {
    const reply = await a.get(`/operations/${id}`);
    status = reply.status;
    last = reply.json;
    if (status === 429) {
      await sleep(2000);
      continue;
    } // limitation de débit : on ralentit au lieu de conclure à un échec
    if (last && TERMINAL.includes(last.statut)) return last;
    await sleep(300);
  }
  throw new Error(`Opération ${id} non terminée : statut=${last?.statut} http=${status}`);
}
async function fault(kind: string, params: Record<string, unknown> = {}): Promise<string> {
  const reply = await a.post('/simulator/faults', { kind, params });
  expect(reply.status).toBe(201);
  faults.push(reply.json.id);
  return reply.json.id;
}
async function clearFaults(): Promise<void> {
  for (const id of faults.splice(0)) await a.request('DELETE', `/simulator/faults/${id}`);
}
const isolate = (ids: string[]) =>
  a.post('/policies/apply', { code: 'isolation', parametres: { machines: ids, mode: 'totale' } });

beforeAll(async () => {
  a = await admin();
  redis = new Redis('redis://127.0.0.1:6379', { maxRetriesPerRequest: 1 });
  const list = (await a.get('/topology/machines')).json.items as Array<{
    id: string;
    nom: string;
    etat: string;
  }>;
  machines = Object.fromEntries(list.map((m) => [m.nom, m]));
  for (const name of ['vm1', 'vm2', 'vm5'])
    expect(machines[name], `machine ${name} du jeu de données`).toBeTruthy();
});
afterAll(async () => {
  await clearFaults();
  redis.disconnect();
});

describe('RG7/RG8 · cycle de vie des opérations', () => {
  it('RG7 succès : en_attente → … → appliquee, étapes tracées, puis retour arrière complet', async () => {
    const reply = await isolate([machines.vm1!.id, machines.vm2!.id]);
    expect(reply.status).toBe(202);
    const done = await waitOperation(reply.json.operation_id);
    expect(done.statut).toBe('appliquee');
    expect(done.etapes.map((s: any) => s.nom)).toEqual(
      expect.arrayContaining(['validation', 'application', 'verification']),
    );
    const rollback = await a.post(`/operations/${reply.json.operation_id}/rollback`);
    expect(rollback.status).toBe(202);
    expect((await waitOperation(rollback.json.operation_id)).statut).toBe('appliquee');
  });

  it('RG7 échec d’application : retour arrière automatique puis statut annulee', async () => {
    await fault('fail_next', { target: 'putFlow', count: 1 });
    const reply = await isolate([machines.vm1!.id, machines.vm2!.id]);
    expect(reply.status).toBe(202);
    const done = await waitOperation(reply.json.operation_id);
    expect(done.statut).toBe('annulee');
    expect(JSON.stringify(done.etapes)).toContain('retour_arriere');
    await clearFaults();
  });

  it('RG7 retour arrière impossible : l’opération finit en echec et n’est jamais bloquée', async () => {
    await fault('fail_endpoint', { path: '/flows/' });
    const reply = await isolate([machines.vm1!.id, machines.vm2!.id]);
    expect(reply.status).toBe(202);
    const done = await waitOperation(reply.json.operation_id);
    expect(['echec', 'annulee']).toContain(done.statut);
    expect(done.statut).toBe('echec');
    await clearFaults();
  });

  it('RG8 un élément verrouillé produit un refus explicite (refusee/TARGET_BUSY), pas une opération bloquée en attente', async () => {
    const key = `sdn:lock:machines:${machines.vm2!.id}`;
    await redis.set(key, 'detenteur-externe', 'PX', 20_000);
    try {
      const reply = await isolate([machines.vm1!.id, machines.vm2!.id]);
      expect(reply.status).toBe(202);
      const done = await waitOperation(reply.json.operation_id);
      expect(done.statut).toBe('refusee');
      expect(JSON.stringify(done.erreur)).toContain('TARGET_BUSY');
      expect(await redis.get(key), 'le verrou d’un autre détenteur n’est jamais supprimé').toBe(
        'detenteur-externe',
      );
    } finally {
      await redis.del(key);
    }
  });

  it('RG8 une seconde demande sur une machine déjà en opération reçoit 409 TARGET_BUSY', async () => {
    await fault('latency', { ms: 1500 });
    const first = await isolate([machines.vm1!.id]);
    expect(first.status).toBe(202);
    const second = await isolate([machines.vm1!.id]);
    expect(second.status).toBe(409);
    expect(second.json.code).toBe('TARGET_BUSY');
    await waitOperation(first.json.operation_id, 40_000);
    await clearFaults();
    const rollback = await a.post(`/operations/${first.json.operation_id}/rollback`);
    if (rollback.status === 202) await waitOperation(rollback.json.operation_id);
  });

  it('RG8 démarrer/arrêter une machine est refusé en 409 pendant qu’une opération est active sur elle', async () => {
    await fault('latency', { ms: 1500 });
    const stop = await a.post(`/topology/machines/${machines.vm5!.id}/stop`);
    expect([202, 409]).toContain(stop.status);
    if (stop.status === 202) {
      const again = await a.post(`/topology/machines/${machines.vm5!.id}/stop`);
      expect(again.status).toBe(409);
      expect(again.json.code).toBe('TARGET_BUSY');
      await waitOperation(stop.json.operation_id, 40_000);
    }
    await clearFaults();
    const start = await a.post(`/topology/machines/${machines.vm5!.id}/start`);
    if (start.status === 202)
      expect(['appliquee', 'refusee']).toContain(
        (await waitOperation(start.json.operation_id)).statut,
      );
  });
});
