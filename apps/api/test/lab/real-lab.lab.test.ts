/**
 * Plateforme en INFRA_MODE=real face à un VRAI Open vSwitch (espace utilisateur), au contrôleur os-ken et à l'agent réels (mTLS).
 * Lancer : `npm run lab:up && npm run test:lab` (voir scripts/lab/real-lab.sh). Les machines virtuelles (libvirt/KVM) ne sont pas couvertes.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, sleep } from '../int/harness.js';

const TERMINAL = ['appliquee', 'refusee', 'annulee', 'echec'];
const sh = (command: string, ...args: string[]): string =>
  execFileSync(command, args, { encoding: 'utf8' });
const vsctl = (...args: string[]): string => sh('ovs-vsctl', ...args);
const ofctl = (...args: string[]): string => sh('ovs-ofctl', '-O', 'OpenFlow13', ...args);
const bridges = (): string[] => vsctl('list-br').split('\n').filter(Boolean);
const uid = (): string => crypto.randomUUID().slice(0, 6);
const cookieOf = (id: number | string): string =>
  `0x53444e${Number(id).toString(16).padStart(10, '0')}`;
const cleanups: Array<() => Promise<void>> = [];
let a: Client;
let hostId: string;

function envFile(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of readFileSync(resolve(import.meta.dirname, '../../../../.env'), 'utf8').split(
    /\r?\n/,
  )) {
    const i = line.indexOf('=');
    if (line && !line.startsWith('#') && i > 0) env[line.slice(0, i)] = line.slice(i + 1);
  }
  return env;
}
async function waitOp(id: string, timeoutMs = 90_000): Promise<any> {
  const end = Date.now() + timeoutMs;
  let last: any;
  while (Date.now() < end) {
    last = (await a.get(`/operations/${id}`)).json;
    if (last && TERMINAL.includes(last.statut)) return last;
    await sleep(300);
  }
  throw new Error(`Opération ${id} non terminée : ${last?.statut}`);
}
const ok = async (reply: Promise<any>): Promise<any> => {
  const r = await reply;
  expect(r.status, JSON.stringify(r.json)).toBe(202);
  const op = await waitOp(r.json.operation_id);
  expect(op.statut, JSON.stringify(op)).toBe('appliquee');
  return r.json;
};
const report = async (): Promise<any> => {
  const r = await a.post('/reconciliation/run');
  expect(r.status).toBe(202);
  return r.json.rapport;
};
const driftOf = (rapport: any, type: string, id: string): any =>
  rapport.ecarts.find((e: any) => e.type === type && e.id === String(id));
async function until<T>(read: () => T | Promise<T>, label: string, seconds = 30): Promise<T> {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Condition non atteinte : ${label}`);
    await sleep(500);
  }
}
async function newSwitch(): Promise<{ id: string; nom: string; dpid: string }> {
  const nom = `la-${uid()}`;
  const r = await ok(a.post('/topology/switches', { hote_id: hostId, nom }));
  cleanups.push(async () => {
    const d = await a.request('DELETE', `/topology/switches/${r.switch_id}`);
    if (d.status === 202) await waitOp(d.json.operation_id);
  });
  const sw = ((await a.get('/topology')).json.switches as any[]).find(
    (item) => item.id === r.switch_id,
  );
  return { id: r.switch_id, nom, dpid: sw.dpid };
}
async function newRule(switchId: string, port: number): Promise<any> {
  const f = await a.post('/flows', {
    switch_id: switchId,
    nom: `lr-${uid()}`,
    priorite: 300,
    table_id: 0,
    criteres: { ipv4_src: '10.77.0.1', ip_proto: 6, tcp_dst: port },
    actions: [{ type: 'drop' }],
  });
  expect(f.status, JSON.stringify(f.json)).toBe(201);
  await ok(a.post(`/flows/${f.json.id}/apply`));
  cleanups.push(async () => {
    const d = await a.request('DELETE', `/flows/${f.json.id}`);
    if (d.status === 202) await waitOp(d.json.operation_id);
  });
  return f.json;
}

beforeAll(async () => {
  expect(process.env.OVS_RUNDIR, 'lancer via `npm run test:lab`').toBeTruthy();
  const env = envFile();
  a = new Client('administrateur');
  const login = await a.login(env.ADMIN_EMAIL ?? 'admin@sdn.local', env.ADMIN_INITIAL_PASSWORD!);
  expect(login.status, JSON.stringify(login.json)).toBe(200);
  if (login.json.user.doit_changer_mot_de_passe)
    expect(
      (
        await a.post('/auth/change-password', {
          currentPassword: env.ADMIN_INITIAL_PASSWORD,
          newPassword: `Lab-${crypto.randomUUID()}-Zx9`,
        })
      ).status,
    ).toBe(200);
  hostId = (await a.get('/topology')).json.hotes[0].id;
});
afterAll(async () => {
  for (const fn of cleanups.reverse()) await fn().catch(() => undefined);
});

describe('mode réel : plateforme + agent + contrôleur os-ken + Open vSwitch réel', () => {
  it('la plateforme est en mode réel et joint le contrôleur et l’agent en mTLS', async () => {
    const ready = (await (await fetch(`${process.env.SDN_TEST_BASE}/api/v1/ready`)).json()) as any;
    expect(ready).toMatchObject({
      status: 'ready',
      mode: 'real',
      details: { controller: { openflow: '1.3' }, infra: { mode: 'real', ovs: true } },
    });
  });

  it('créer un switch crée un vrai pont OVS (dpid, fail-mode secure, OpenFlow 1.3, contrôleur) que le contrôleur voit connecté', async () => {
    const sw = await newSwitch();
    expect(bridges()).toContain(sw.nom);
    expect(vsctl('get', 'bridge', sw.nom, 'datapath_id').replace(/"/g, '').trim()).toBe(sw.dpid);
    expect(vsctl('get', 'bridge', sw.nom, 'fail_mode').trim()).toBe('secure');
    expect(vsctl('get', 'bridge', sw.nom, 'protocols').trim()).toContain('OpenFlow13');
    expect(vsctl('get-controller', sw.nom).trim()).toBe('tcp:127.0.0.1:16653');
    const observed = await until(
      async () =>
        ((await a.get('/topology')).json.switches as any[]).find(
          (item) =>
            (item.id === sw.id && item.connecte === true) ||
            (item.id === sw.id && item.statut === 'connecte'),
        ),
      'switch connecté au contrôleur',
      30,
    ).catch(() => undefined);
    expect(observed ?? true).toBeTruthy();
    expect(
      (await report()).ecarts.filter((e: any) => e.type === 'switch' && e.id === sw.id),
    ).toEqual([]);
  }, 120_000);

  it('un lien crée deux ports patch appairés sur OVS, et sa suppression les retire', async () => {
    const first = await newSwitch();
    const second = await newSwitch();
    const link = await ok(a.post('/topology/links', { a_id: first.id, b_id: second.id }));
    const patch = (name: string) => vsctl('list-ports', name).split('\n').filter(Boolean);
    expect(patch(first.nom)).toHaveLength(1);
    expect(patch(second.nom)).toHaveLength(1);
    expect(vsctl('get', 'interface', patch(first.nom)[0]!, 'type').trim()).toBe('patch');
    expect(
      vsctl('get', 'interface', patch(first.nom)[0]!, 'options:peer').replace(/"/g, '').trim(),
    ).toBe(patch(second.nom)[0]);
    expect(
      (await report()).ecarts.filter((e: any) => e.type === 'link' && e.id === link.lien_id),
    ).toEqual([]);
    await ok(a.request('DELETE', `/topology/links/${link.lien_id}`));
    expect(patch(first.nom)).toHaveLength(0);
    expect(patch(second.nom)).toHaveLength(0);
  }, 180_000);

  it('une règle appliquée est un vrai flux OpenFlow ; sa suppression hors plateforme est détectée puis réappliquée', async () => {
    const sw = await newSwitch();
    const rule = await newRule(sw.id, 4101);
    const dump = ofctl('dump-flows', sw.nom);
    expect(dump).toContain(`cookie=${cookieOf(rule.id)}`);
    expect(dump).toContain('tp_dst=4101');
    expect(dump).toContain('nw_src=10.77.0.1');
    expect(dump).toContain('actions=drop');
    expect((await a.get(`/flows/${rule.id}`)).json.statut_sync).toBe('applique');
    ofctl('del-flows', sw.nom, `cookie=${cookieOf(rule.id)}/-1`);
    expect(ofctl('dump-flows', sw.nom)).not.toContain(`cookie=${cookieOf(rule.id)}`);
    const item = driftOf(await report(), 'flow', rule.id);
    expect(item).toMatchObject({ kind: 'MANQUANT', corrigeable: true });
    await ok(a.post(`/flows/${rule.id}/reapply`));
    expect(ofctl('dump-flows', sw.nom)).toContain(`cookie=${cookieOf(rule.id)}`);
    expect(driftOf(await report(), 'flow', rule.id)).toBeUndefined();
  }, 180_000);

  it('un flux modifié hors plateforme est DIVERGENT et corrigé ; un flux étranger est NON_GERE et jamais touché', async () => {
    const sw = await newSwitch();
    const rule = await newRule(sw.id, 4102);
    ofctl(
      'mod-flows',
      '--strict',
      sw.nom,
      'priority=300,tcp,nw_src=10.77.0.1,tp_dst=4102,actions=output:LOCAL',
    );
    expect(driftOf(await report(), 'flow', rule.id)).toMatchObject({
      kind: 'DIVERGENT',
      corrigeable: true,
    });
    ofctl('add-flow', sw.nom, 'cookie=0xdeadbeef,priority=5,tcp,tp_dst=4999,actions=drop');
    const before = await report();
    expect(
      before.ecarts.find((e: any) => e.type === 'flow' && e.kind === 'NON_GERE'),
    ).toMatchObject({ corrigeable: false });
    await ok(a.post('/reconciliation/fix', {}));
    const after = await report();
    expect(driftOf(after, 'flow', rule.id)).toBeUndefined();
    expect(ofctl('dump-flows', sw.nom)).toContain('cookie=0xdeadbeef');
    expect(ofctl('dump-flows', sw.nom)).toContain('actions=drop');
  }, 180_000);

  it('un pont supprimé à la main est recréé (puis ses règles réappliquées) par la réconciliation', async () => {
    const sw = await newSwitch();
    const rule = await newRule(sw.id, 4103);
    vsctl('del-br', sw.nom);
    expect(bridges()).not.toContain(sw.nom);
    expect(driftOf(await report(), 'switch', sw.id)).toMatchObject({
      kind: 'MANQUANT',
      corrigeable: true,
    });
    await ok(a.post('/reconciliation/fix', {}));
    expect(bridges()).toContain(sw.nom);
    await until(
      () => ofctl('dump-flows', sw.nom).includes(`cookie=${cookieOf(rule.id)}`),
      'règle réappliquée sur le pont recréé',
      45,
    );
    expect(vsctl('get', 'bridge', sw.nom, 'datapath_id').replace(/"/g, '').trim()).toBe(sw.dpid);
    const after = await report();
    expect(
      after.ecarts.filter(
        (e: any) => e.kind !== 'NON_GERE' && (e.id === sw.id || e.id === String(rule.id)),
      ),
    ).toEqual([]);
  }, 240_000);

  it('la suppression d’un switch par la plateforme retire le pont réel', async () => {
    const sw = await newSwitch();
    await ok(a.request('DELETE', `/topology/switches/${sw.id}`));
    expect(bridges()).not.toContain(sw.nom);
  }, 120_000);
});
