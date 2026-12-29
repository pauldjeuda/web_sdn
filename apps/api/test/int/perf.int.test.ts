import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin, sleep, type Client } from './harness.js';

/** Performance (cahier des charges : opérations < 5 s au p95). Mesures sur la pile simulée ; le réel reste à mesurer (PENDING-REAL-ENV). */
const TERMINAL = ['appliquee', 'refusee', 'annulee', 'echec'];
let a: Client;
let hostId: string;
const created: string[] = [];
const p95 = (values: number[]): number =>
  [...values].sort((x, y) => x - y)[Math.max(0, Math.ceil(values.length * 0.95) - 1)] ?? 0;

async function waitOp(id: string): Promise<any> {
  const end = Date.now() + 30_000;
  while (Date.now() < end) {
    const op = (await a.get(`/operations/${id}`)).json;
    if (op && TERMINAL.includes(op.statut)) return op;
    await sleep(50);
  }
  throw new Error(`Opération ${id} non terminée`);
}

beforeAll(async () => {
  a = await admin();
  hostId = (await a.get('/topology')).json.hotes[0].id;
});
afterAll(async () => {
  for (const id of created.reverse()) {
    const d = await a.request('DELETE', `/topology/switches/${id}`);
    if (d.status === 202) await waitOp(d.json.operation_id).catch(() => undefined);
  }
});

describe('Performance', () => {
  it('PERF lectures : GET /topology et /operations ont un p95 < 500 ms', async () => {
    const samples: number[] = [];
    for (let i = 0; i < 30; i += 1) {
      const t = performance.now();
      expect((await a.get(i % 2 ? '/topology' : '/operations?limit=20')).status).toBe(200);
      samples.push(performance.now() - t);
    }
    expect(p95(samples), `p95 = ${Math.round(p95(samples))} ms`).toBeLessThan(500);
  });
  it('PERF opérations : création puis suppression de switch, p95 de bout en bout < 5 000 ms', async () => {
    const samples: number[] = [];
    for (let i = 0; i < 8; i += 1) {
      const t = performance.now();
      const reply = await a.post('/topology/switches', {
        hote_id: hostId,
        nom: `pf-${crypto.randomUUID().slice(0, 6)}`,
      });
      expect(reply.status, JSON.stringify(reply.json)).toBe(202);
      expect((await waitOp(reply.json.operation_id)).statut).toBe('appliquee');
      samples.push(performance.now() - t);
      const removal = await a.request('DELETE', `/topology/switches/${reply.json.switch_id}`);
      expect(removal.status).toBe(202);
      expect((await waitOp(removal.json.operation_id)).statut).toBe('appliquee');
    }
    expect(p95(samples), `p95 = ${Math.round(p95(samples))} ms`).toBeLessThan(5000);
  });
});
