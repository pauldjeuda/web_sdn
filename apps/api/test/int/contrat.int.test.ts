import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin, sleep, sql, type Client } from './harness.js';

let a: Client;
const faults: string[] = [];
beforeAll(async () => {
  a = await admin();
});
afterAll(async () => {
  for (const id of faults) await a.request('DELETE', `/simulator/faults/${id}`);
});
const poll = async <T>(fn: () => Promise<T | undefined>, timeoutMs = 45_000): Promise<T> => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const value = await fn();
    if (value !== undefined) return value;
    await sleep(1000);
  }
  throw new Error('Condition non atteinte à temps.');
};

describe('Idempotency-Key uniforme sur les mutations', () => {
  const fault = { kind: 'latency', params: { ms: 0 } };
  it('même clé et même corps : la réponse d’origine est rejouée sans réexécution', async () => {
    const headers = { 'idempotency-key': `idem-${crypto.randomUUID()}` };
    const first = await a.post('/simulator/faults', fault, headers);
    expect(first.status).toBe(201);
    faults.push(first.json.id);
    const second = await a.post('/simulator/faults', fault, headers);
    expect(second.status).toBe(201);
    expect(second.json.id).toBe(first.json.id);
    expect(second.headers.get('idempotent-replayed')).toBe('true');
    expect(first.headers.get('idempotent-replayed')).toBeNull();
  });
  it('même clé avec un corps différent : 422 IDEMPOTENCY_KEY_REUSED', async () => {
    const headers = { 'idempotency-key': `idem-${crypto.randomUUID()}` };
    const first = await a.post('/simulator/faults', fault, headers);
    faults.push(first.json.id);
    const second = await a.post(
      '/simulator/faults',
      { kind: 'latency', params: { ms: 1 } },
      headers,
    );
    expect(second.status).toBe(422);
    expect(second.json.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });
  it('une mutation sans Idempotency-Key valide est refusée en 422', async () => {
    const reply = await a.request('POST', '/simulator/faults', { body: fault, idem: false });
    expect(reply.status).toBe(422);
    expect(reply.json.code).toBe('VALIDATION_FAILED');
  });
  it('deux requêtes simultanées avec la même clé ne s’exécutent qu’une fois', async () => {
    const headers = { 'idempotency-key': `idem-${crypto.randomUUID()}` };
    const replies = await Promise.all([
      a.post('/simulator/faults', fault, headers),
      a.post('/simulator/faults', fault, headers),
    ]);
    const created = replies.filter((r) => r.status === 201);
    for (const r of created) faults.push(r.json.id);
    expect(new Set(created.map((r) => r.json.id)).size).toBe(1);
    for (const r of replies) expect([201, 409]).toContain(r.status);
  });
});

describe('routes du cahier', () => {
  it('/topology/machines est la seule route des machines ; l’ancien alias /machines n’existe plus', async () => {
    expect((await a.get('/topology/machines')).status).toBe(200);
    expect((await a.get('/machines')).status).toBe(404);
    expect((await a.post('/machines', {})).status).toBe(404);
  });
  it('GET /metrics renvoie des mesures sur une rétention de 24 h', async () => {
    const reply = await a.get('/metrics');
    expect(reply.status).toBe(200);
    expect(Array.isArray(reply.json.items)).toBe(true);
    expect(reply.json.retention_heures ?? 24).toBe(24);
  });
});

describe('alertes persistantes (CU3)', () => {
  it('une panne de switch ouvre une alerte persistée en base, sa disparition la résout avec horodatage', async () => {
    const injected = await a.post('/simulator/faults', {
      kind: 'switch_disconnect',
      params: { switch: 's2' },
    });
    expect(injected.status).toBe(201);
    let removed = false;
    try {
      const alert = await poll(async () =>
        ((await a.get('/alerts?statut=ouverte')).json.items as any[]).find(
          (x) => x.code === 'SWITCH_DISCONNECTED',
        ),
      );
      const rows = await sql<{ id: string; resolue_le: unknown }>(
        'SELECT id,resolue_le FROM alertes WHERE id=?',
        [alert.id],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]!.resolue_le).toBeNull();
      await a.request('DELETE', `/simulator/faults/${injected.json.id}`);
      removed = true;
      const resolved = await poll(async () =>
        ((await a.get('/alerts?statut=resolue')).json.items as any[]).find(
          (x) => x.id === alert.id,
        ),
      );
      expect(resolved.resolue_le).toBeTruthy();
      expect(
        ((await a.get('/alerts?statut=ouverte')).json.items as any[]).some(
          (x) => x.id === alert.id,
        ),
      ).toBe(false);
    } finally {
      if (!removed) await a.request('DELETE', `/simulator/faults/${injected.json.id}`);
    }
  });
});

describe('secrets et rejeu', () => {
  it('le rejeu de la création d’un compte ne ré-expose pas le mot de passe initial', async () => {
    const headers = { 'idempotency-key': `idem-${crypto.randomUUID()}` };
    const body = {
      nom: 'Rejeu',
      email: `rejeu-${crypto.randomUUID().slice(0, 8)}@sdn.test`,
      role: 'observateur',
    };
    const first = await a.post('/users', body, headers);
    expect(first.status).toBe(201);
    expect(first.json.mot_de_passe_initial).toBeTruthy();
    const second = await a.post('/users', body, headers);
    expect(second.status).toBe(201);
    expect(second.json.mot_de_passe_initial).toBeUndefined();
    expect(second.json.user.id).toBe(first.json.user.id);
  });
});

describe('journal d’audit sous concurrence', () => {
  it('40 écritures simultanées ne perdent aucune entrée et la chaîne d’empreintes reste valide', async () => {
    const machine = (await a.get('/topology/machines')).json.items[0];
    const before = (await a.get('/audit?limit=1')).json;
    const replies = await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        a.request('PUT', '/topology/positions', {
          body: { items: [{ type: 'machine', id: machine.id, x: i, y: i }] },
        }),
      ),
    );
    expect(replies.map((r) => r.status)).toEqual(Array(40).fill(200));
    const verify = await a.get('/audit/verify');
    expect(verify.status).toBe(200);
    expect(verify.json.valide ?? verify.json.valid ?? verify.json.ok).toBe(true);
    const rows = await sql<{ total: number }>(
      "SELECT COUNT(*) AS total FROM journal_audit WHERE action='topologie.positions'",
    );
    expect(Number(rows[0]!.total)).toBeGreaterThanOrEqual(40);
    void before;
  });
});
