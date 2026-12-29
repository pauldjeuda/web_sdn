import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  byId,
  CATALOG,
  RESTARTABLE_UNITS,
  SCRIPTS,
  type ResourceDef,
} from '../src/resources/catalog.js';
import { createHelperServer, HelperUnavailableError, RemoteHost } from '../src/resources/helper.js';
import { LocalHost, SimulatedHost, type Exec } from '../src/resources/host.js';
import { buildPlan, dependencyOrder, requiredIds, type State } from '../src/resources/planner.js';

const def = (
  id: string,
  depend: string[] = [],
  installer: ResourceDef['installer'] = [{ kind: 'mkdir', path: '/x' }],
): ResourceDef => ({
  id,
  nom: id,
  categorie: 'logiciel',
  description: '',
  requis: true,
  depend,
  verifier: [],
  installer,
});
const states = (ids: Record<string, State>): Map<string, State> => new Map(Object.entries(ids));

describe('ressources : catalogue et plan', () => {
  it('le catalogue est cohérent : dépendances connues, sans cycle, scripts livrés, explication quand rien n’est automatisable', () => {
    expect(() => dependencyOrder(CATALOG.map((item) => item.id))).not.toThrow();
    for (const item of CATALOG)
      if (item.installer.length === 0) expect(item.manuel, item.id).toBeTruthy();
    for (const script of SCRIPTS)
      expect(existsSync(resolve(import.meta.dirname, '../../../scripts/real', script))).toBe(true);
  });
  it('les dépendances passent avant ce qui en dépend', () => {
    const order = dependencyOrder(requiredIds());
    for (const id of order)
      for (const dep of byId(id)!.depend)
        expect(order.indexOf(dep)).toBeLessThan(order.indexOf(id));
  });
  it('un cycle ou un identifiant inconnu est refusé', () => {
    expect(() => dependencyOrder(['a'], [def('a', ['b']), def('b', ['a'])])).toThrow(/circulaire/);
    expect(() => dependencyOrder(['z'], [])).toThrow(/inconnue/);
  });
  it('déjà en place → ignoré ; blocage manuel → propagé aux dépendants, pas aux autres', () => {
    const catalog = [def('a', [], []), def('b', ['a']), def('c'), def('d')];
    const plan = buildPlan(
      ['b', 'c', 'd'],
      states({ a: 'bloque', b: 'absent', c: 'ok', d: 'absent' }),
      catalog,
    );
    expect(plan.map((item) => [item.id, item.action])).toEqual([
      ['a', 'bloque'],
      ['b', 'bloque'],
      ['c', 'deja_ok'],
      ['d', 'installer'],
    ]);
  });
});

describe('ressources : hôte réel (commandes interceptées)', () => {
  const content = Buffer.from('image de test');
  const sha = createHash('sha512').update(content).digest('hex');
  const download = (dest: string): ResourceDef => ({
    ...def('img'),
    verifier: [{ kind: 'file', path: dest }],
    installer: [
      {
        kind: 'download',
        url: 'https://exemple.test/i.qcow2',
        checksum_url: 'https://exemple.test/SUMS',
        checksum_name: 'i.qcow2',
        dest,
        algo: 'sha512',
      },
    ],
  });
  const fetchWith = (sums: string) =>
    (async (url: string | URL | Request) =>
      new Response(String(url).endsWith('SUMS') ? sums : content)) as typeof fetch;
  it('télécharge, vérifie l’empreinte puis installe', async () => {
    const dest = join(mkdtempSync(join(tmpdir(), 'res-')), 'sous', 'i.qcow2');
    const log: string[] = [];
    await new LocalHost({
      fetchImpl: fetchWith(`${'0'.repeat(128)}  autre.qcow2\n${sha}  i.qcow2\n`),
    }).install(download(dest), (line) => log.push(line));
    expect(readFileSync(dest)).toEqual(content);
    expect(log.at(-1)).toContain('conforme');
  });
  it('empreinte différente : rien n’est installé, le fichier partiel est supprimé', async () => {
    const dest = join(mkdtempSync(join(tmpdir(), 'res-')), 'i.qcow2');
    await expect(
      new LocalHost({ fetchImpl: fetchWith(`${'0'.repeat(128)}  i.qcow2`) }).install(
        download(dest),
        () => undefined,
      ),
    ).rejects.toThrow(/Empreinte différente/);
    expect(existsSync(dest)).toBe(false);
    expect(existsSync(`${dest}.part`)).toBe(false);
  });
  it('commande en échec ou vérification finale négative : l’installation échoue', async () => {
    const calls: string[] = [];
    const failing: Exec = async (file, args) => {
      calls.push([file, ...args].join(' '));
      return { code: 1, output: 'E: panne' };
    };
    await expect(
      new LocalHost({ exec: failing }).install(byId('ovs')!, () => undefined),
    ).rejects.toThrow(/bash a échoué/);
    expect(calls).toEqual(['bash /opt/sdn/hypervisor/scripts/real/install-ovs.sh']);
    const silent: Exec = async (file, args) => ({
      code: args[0] === 'is-active' ? 3 : 0,
      output: '',
    });
    await expect(
      new LocalHost({ exec: silent }).install(byId('agent')!, () => undefined),
    ).rejects.toThrow(/Vérification après installation/);
  });
  it('KVM : indicateur processeur et périphérique sont tous deux exigés', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kvm-'));
    const cpuinfo = join(dir, 'cpuinfo');
    const kvm = join(dir, 'kvm');
    writeFileSync(cpuinfo, 'flags : fpu vmx sse\n');
    const host = new LocalHost({ paths: { cpuinfo, kvm } });
    expect((await host.check(byId('kvm')!)).ok).toBe(false);
    writeFileSync(kvm, '');
    expect((await host.check(byId('kvm')!)).ok).toBe(true);
  });
});

describe('ressources : service privilégié', () => {
  let close: (() => void) | undefined;
  afterEach(() => close?.());
  const listen = async (host: SimulatedHost): Promise<string> => {
    const path = join(mkdtempSync(join(tmpdir(), 'sock-')), 'h.sock');
    const server = createHelperServer(host);
    await new Promise<void>((done) => {
      server.listen(path, done);
    });
    close = () => server.close();
    return path;
  };
  const raw = (socketPath: string, method: string, path: string): Promise<number> =>
    new Promise((done, fail) => {
      const req = request({ socketPath, method, path }, (res) => {
        res.resume();
        done(res.statusCode ?? 0);
      });
      req.on('error', fail);
      req.end();
    });
  it('n’accepte que le catalogue : ni chemin, ni unité, ni paramètre arbitraire', async () => {
    const path = await listen(new SimulatedHost());
    for (const target of [
      '/install/inconnu',
      '/restart/ssh',
      '/install/..%2Fetc',
      '/install/ovs;id',
      '/exec/ls',
      '/install/ovs?x=1',
    ])
      expect(await raw(path, 'POST', target), target).toBe(404);
    expect(await raw(path, 'GET', '/install/ovs')).toBe(405);
    expect(RESTARTABLE_UNITS).not.toContain('ssh');
  });
  it('transmet le journal, le succès et l’erreur ; une seule action à la fois', async () => {
    const host = new RemoteHost(await listen(new SimulatedHost([], 60, new Set(['iperf3']))));
    const log: string[] = [];
    expect((await host.check(byId('ovs')!)).ok).toBe(false);
    const first = host.install(byId('ovs')!, (line) => log.push(line));
    await new Promise((done) => {
      setTimeout(done, 20);
    });
    await expect(host.restart('sdn-agent', () => undefined)).rejects.toThrow(/en cours/);
    await first;
    expect(log.length).toBe(2);
    expect((await host.check(byId('ovs')!)).ok).toBe(true);
    await expect(host.install(byId('iperf3')!, () => undefined)).rejects.toThrow(/Échec simulé/);
  });
  it('service absent : erreur explicite', async () => {
    await expect(new RemoteHost('/nulle/part.sock').check(byId('ovs')!)).rejects.toBeInstanceOf(
      HelperUnavailableError,
    );
  });
});
