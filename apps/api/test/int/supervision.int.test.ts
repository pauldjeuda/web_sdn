import { afterAll, describe, expect, it } from 'vitest';
import { admin, createUser, openWs, sleep, type Client } from './harness.js';

const faults: string[] = [];
let a: Client;
async function until<T>(task: () => Promise<T | undefined>, timeoutMs = 60_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const value = await task();
    if (value !== undefined) return value;
    await sleep(1000);
  }
  throw new Error('Condition non atteinte dans le délai imparti.');
}
afterAll(async () => {
  for (const id of faults) await a?.request('DELETE', `/simulator/faults/${id}`);
});

describe('CU2/CU3 · supervision', () => {
  it('CU2 les débits par port sont mesurés, rattachés à leur machine ou lien, et non négatifs', async () => {
    a = await admin();
    const ports = await until(async () => {
      const r = await a.get('/metrics/ports');
      return r.json.items.some((p: any) => p.rx_bps > 0) ? r.json : undefined;
    });
    expect(ports.collected_at).toBeTruthy();
    for (const p of ports.items) {
      expect(p.rx_bps).toBeGreaterThanOrEqual(0);
      expect(p.tx_bps).toBeGreaterThanOrEqual(0);
      expect(p.switch_nom).toBeTruthy();
      expect(p.port_nom).toBeTruthy();
    }
    expect(
      ports.items.some((p: any) => p.cible?.type === 'machine' && /^vm\d$/.test(p.cible.nom)),
    ).toBe(true);
    expect(ports.items.some((p: any) => p.cible?.type === 'lien')).toBe(true);
  }, 90_000);
  it('CU3 le débit de chaque lien est mesuré dans les deux sens (null tant qu’aucune mesure)', async () => {
    const links = await until(async () => {
      const r = await a.get('/metrics/links');
      return r.json.items.some((l: any) => l.mesure) ? r.json : undefined;
    });
    const measured = links.items.find((l: any) => l.mesure);
    expect(measured.a_vers_b_bps).toBeGreaterThan(0);
    expect(measured.b_vers_a_bps).toBeGreaterThan(0);
    expect(measured.total_bps).toBe(measured.a_vers_b_bps + measured.b_vers_a_bps);
    for (const l of links.items.filter((item: any) => !item.mesure)) expect(l.total_bps).toBeNull();
  }, 90_000);
  it('CU2 l’historique d’un port renvoie une série bornée à 24 h, et refuse les paramètres invalides', async () => {
    const ports = (await a.get('/metrics/ports')).json.items;
    const port = ports[0];
    const series = await a.get(
      `/metrics/ports/history?dpid=${port.dpid}&port_no=${port.port_no}&minutes=60`,
    );
    expect(series.status).toBe(200);
    expect(series.json.retention_minutes).toBe(1440);
    expect(Array.isArray(series.json.items)).toBe(true);
    for (const item of series.json.items) expect(typeof item.rx_bps).toBe('number');
    expect((await a.get('/metrics/ports/history?dpid=zz&port_no=1')).status).toBe(422);
    expect(
      (await a.get(`/metrics/ports/history?dpid=${port.dpid}&port_no=1&minutes=99999`)).status,
    ).toBe(422);
  });
  it('CU3 la topologie ne contient aucune donnée factice : débit de lien mesuré ou null, règles comptées', async () => {
    const topo = (await a.get('/topology')).json;
    for (const l of topo.liens)
      expect(
        l.debit_mbps === null || (typeof l.debit_mbps === 'number' && l.debit_mbps !== 8.4),
      ).toBe(true);
    for (const s of topo.switches) expect(Number.isInteger(s.nombre_regles)).toBe(true);
    expect(topo.hotes[0]).toHaveProperty('mode');
  });
  it('RG2 un observateur lit les métriques mais pas un visiteur anonyme', async () => {
    const viewer = await createUser('observateur');
    for (const path of ['/metrics/ports', '/metrics/links'])
      expect((await viewer.client.get(path)).status).toBe(200);
    const anonymous = await fetch(
      `${process.env.SDN_TEST_BASE ?? 'https://localhost:8443'}/api/v1/metrics/ports`,
    )
      .then((r) => r.status)
      .catch(() => 401);
    expect([401, 403]).toContain(anonymous);
  });
  it('CU3 la topologie est poussée en direct : un lien coupé déclenche topology.changed sans interrogation', async () => {
    const viewer = await createUser('observateur');
    const ws = await openWs({ cookie: viewer.client.cookieHeader });
    expect(ws.opened).toBe(true);
    const before = ws.events.length;
    const fault = await a.post('/simulator/faults', {
      kind: 'link_down',
      params: { link: 'p-s1-s2' },
    });
    expect(fault.status).toBe(201);
    faults.push(fault.json.id);
    const changed = await until(
      async () =>
        ws.events.slice(before).some((e) => e.event === 'topology.changed') ? true : undefined,
      60_000,
    );
    expect(changed).toBe(true);
    const topo = await until(async () => {
      const t = (await a.get('/topology')).json;
      return t.liens.some((l: any) => l.etat === 'en_panne') ? t : undefined;
    });
    expect(topo.liens.some((l: any) => l.etat === 'en_panne')).toBe(true);
    await a.request('DELETE', `/simulator/faults/${fault.json.id}`);
    faults.pop();
    const restored = await until(
      async () =>
        ws.events.slice(before).filter((e) => e.event === 'topology.changed').length >= 2
          ? true
          : undefined,
      60_000,
    );
    expect(restored).toBe(true);
    ws.close();
  }, 150_000);
});
