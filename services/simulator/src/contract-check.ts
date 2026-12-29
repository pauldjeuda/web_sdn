/**
 * Vérification de contrat des adaptateurs (contrôleur + agent), identique contre le simulateur, l'agent en mode mémoire ou l'hôte réel.
 *   CONTROLLER_URL, INFRA_URL, ADAPTER_TOKEN  : cibles (par défaut le simulateur local)
 *   ADAPTER_CA_PATH / ADAPTER_CERT_PATH / ADAPTER_KEY_PATH : mTLS (obligatoire en https)
 *   CONTRACT_MUTATE=1 : crée puis supprime des ressources de test (préfixe « ctr- ») ; sans cela, lecture seule.
 *   CONTRACT_SKIP_CONTROLLER=1 / CONTRACT_SKIP_INFRA=1 : ne tester qu'un seul adaptateur.
 */
import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { Agent, request as httpsRequest } from 'node:https';

const controllerUrl = process.env.CONTROLLER_URL ?? 'http://127.0.0.1:9000/controller';
const infraUrl = process.env.INFRA_URL ?? 'http://127.0.0.1:9000/infra';
const token = process.env.ADAPTER_TOKEN ?? 'replace-this-development-token';
const { ADAPTER_CA_PATH: ca, ADAPTER_CERT_PATH: cert, ADAPTER_KEY_PATH: key } = process.env;
const agent =
  ca && cert && key
    ? new Agent({
        ca: readFileSync(ca),
        cert: readFileSync(cert),
        key: readFileSync(key),
        minVersion: 'TLSv1.2',
      })
    : undefined;
const mutate = process.env.CONTRACT_MUTATE === '1';
const failures: string[] = [];
let checks = 0;

type Reply = { status: number; body: unknown };
function call(
  base: string,
  method: string,
  path: string,
  body?: unknown,
  auth = true,
): Promise<Reply> {
  const url = new URL(`${base}${path}`);
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = send(
      url,
      {
        method,
        headers: {
          ...(auth ? { authorization: `Bearer ${token}` } : {}),
          ...(payload
            ? {
                'content-type': 'application/json',
                'content-length': String(Buffer.byteLength(payload)),
              }
            : {}),
        },
        ...(agent ? { agent } : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) : undefined });
        });
      },
    );
    req.setTimeout(15000, () => req.destroy(new Error('TIMEOUT')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}
function expect(label: string, condition: boolean, detail?: unknown): void {
  checks += 1;
  if (!condition)
    failures.push(`${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
}
const hex16 = /^[0-9a-f]{16}$/;

async function controllerContract(): Promise<void> {
  const unauthorized = await call(controllerUrl, 'GET', '/health', undefined, false);
  expect('controller: jeton obligatoire', unauthorized.status === 401, unauthorized.status);
  const health = await call(controllerUrl, 'GET', '/health');
  const h = health.body as { status?: string; openflow?: string; started_at?: string };
  expect(
    'controller.health',
    health.status === 200 &&
      h.status === 'ok' &&
      h.openflow === '1.3' &&
      typeof h.started_at === 'string',
    health,
  );
  const switches = await call(controllerUrl, 'GET', '/switches');
  const list = switches.body as Array<{
    dpid: string;
    connected: boolean;
    ports: Array<{ port_no: number; name: string; state: string }>;
  }>;
  expect(
    'controller.switches (tableau de {dpid, connected, ports})',
    switches.status === 200 &&
      Array.isArray(list) &&
      list.every(
        (s) => hex16.test(s.dpid) && typeof s.connected === 'boolean' && Array.isArray(s.ports),
      ),
    switches,
  );
  const links = await call(controllerUrl, 'GET', '/links');
  expect('controller.links', links.status === 200 && Array.isArray(links.body), links);
  const unknown = await call(controllerUrl, 'GET', '/switches/00000000deadbeef/flows');
  expect('controller.flows d’un switch inconnu → 404', unknown.status === 404, unknown);
  const target = list.find((s) => s.connected);
  if (!target) {
    process.stdout.write('  controller : aucun switch connecté, contrat d’écriture non exercé.\n');
    return;
  }
  const flows = await call(controllerUrl, 'GET', `/switches/${target.dpid}/flows`);
  expect(
    'controller.flows',
    flows.status === 200 &&
      Array.isArray(flows.body) &&
      (flows.body as Array<{ cookie: string }>).every((f) => /^0x[0-9a-fA-F]{16}$/.test(f.cookie)),
    flows,
  );
  const stats = await call(controllerUrl, 'GET', `/switches/${target.dpid}/stats/ports`);
  expect('controller.stats/ports', stats.status === 200 && Array.isArray(stats.body), stats);
  if (!mutate) return;
  const cookie = '0x53444e00000fffff';
  const rule = { table_id: 0, priority: 7, match: { in_port: 65000 }, actions: [{ type: 'drop' }] };
  expect(
    'controller.put flow',
    (await call(controllerUrl, 'PUT', `/switches/${target.dpid}/flows/${cookie}`, rule)).status ===
      200,
  );
  const observed = (
    (await call(controllerUrl, 'GET', `/switches/${target.dpid}/flows`)).body as Array<{
      cookie: string;
      priority: number;
      match: unknown;
      actions: unknown;
    }>
  ).find((f) => f.cookie === cookie);
  expect(
    'controller: le flux relu est identique',
    JSON.stringify(observed?.match) === JSON.stringify(rule.match) &&
      JSON.stringify(observed?.actions) === JSON.stringify(rule.actions) &&
      observed?.priority === 7,
    observed,
  );
  expect(
    'controller.flux invalide → 422',
    (
      await call(controllerUrl, 'PUT', `/switches/${target.dpid}/flows/${cookie}`, {
        priority: 1,
        match: { inconnu: 1 },
        actions: [],
      })
    ).status === 422,
  );
  expect(
    'controller.delete flow (idempotent)',
    (await call(controllerUrl, 'DELETE', `/switches/${target.dpid}/flows/${cookie}`)).status ===
      204 &&
      (await call(controllerUrl, 'DELETE', `/switches/${target.dpid}/flows/${cookie}`)).status ===
        204,
  );
  expect(
    'controller.put meter',
    (
      await call(controllerUrl, 'PUT', `/switches/${target.dpid}/meters/4000`, {
        rate_kbps: 1000,
        burst_kb: 100,
      })
    ).status === 200,
  );
  expect(
    'controller.delete meter',
    (await call(controllerUrl, 'DELETE', `/switches/${target.dpid}/meters/4000`)).status === 204,
  );
}

async function infraContract(): Promise<void> {
  expect(
    'infra: jeton obligatoire',
    (await call(infraUrl, 'GET', '/health', undefined, false)).status === 401,
  );
  const health = (await call(infraUrl, 'GET', '/health')).body as {
    status?: string;
    mode?: string;
  };
  expect(
    'infra.health',
    typeof health?.mode === 'string' && typeof health?.status === 'string',
    health,
  );
  const inspect = await call(infraUrl, 'GET', '/inspect');
  const body = inspect.body as {
    bridges?: Array<{ name: string; dpid: string; ports: unknown[] }>;
    vms?: Array<{ id: string; name: string; state: string; mac: string }>;
    collected_at?: string;
  };
  expect(
    'infra.inspect',
    inspect.status === 200 &&
      Array.isArray(body.bridges) &&
      Array.isArray(body.vms) &&
      typeof body.collected_at === 'string',
    inspect,
  );
  if (!mutate) return;
  const ok = (r: Reply) => r.status >= 200 && r.status < 300;
  const find = async () =>
    (await call(infraUrl, 'GET', '/inspect')).body as {
      bridges: Array<{
        name: string;
        dpid: string;
        fail_mode: string;
        ports: Array<{ name: string; type: string; peer?: string }>;
      }>;
      vms: Array<{
        id: string;
        name: string;
        state: string;
        bridge: string | null;
        port: string | null;
        mac: string;
      }>;
    };
  const b1 = 'ctr-a';
  const b2 = 'ctr-b';
  const vm = 'ctr-vm';
  const id = '4c545200-0000-4000-8000-000000000001';
  const mac = '02:00:00:ce:00:01';
  expect(
    'infra.put bridge 1',
    ok(
      await call(infraUrl, 'PUT', `/bridges/${b1}`, {
        dpid: '00000000000c0001',
        controller_target: 'tcp:127.0.0.1:6653',
        fail_mode: 'secure',
        protocols: 'OpenFlow13',
      }),
    ),
  );
  expect(
    'infra.put bridge 2 (idempotent)',
    ok(
      await call(infraUrl, 'PUT', `/bridges/${b2}`, {
        dpid: '00000000000c0002',
        controller_target: 'tcp:127.0.0.1:6653',
        fail_mode: 'secure',
        protocols: 'OpenFlow13',
      }),
    ) &&
      ok(
        await call(infraUrl, 'PUT', `/bridges/${b2}`, {
          dpid: '00000000000c0002',
          controller_target: 'tcp:127.0.0.1:6653',
          fail_mode: 'secure',
          protocols: 'OpenFlow13',
        }),
      ),
  );
  let seen = await find();
  expect(
    'infra: les ponts apparaissent avec leur dpid',
    seen.bridges.find((b) => b.name === b1)?.dpid === '00000000000c0001' &&
      seen.bridges.find((b) => b.name === b1)?.fail_mode === 'secure',
    seen.bridges.filter((b) => b.name.startsWith('ctr-')),
  );
  expect(
    'infra.put link',
    ok(
      await call(infraUrl, 'PUT', '/links/ctr-a-ctr-b', {
        bridge_a: b1,
        port_a: 'p-ctr-a',
        bridge_b: b2,
        port_b: 'p-ctr-b',
      }),
    ),
  );
  expect(
    'infra.link vers pont inconnu → 404',
    (
      await call(infraUrl, 'PUT', '/links/ctr-x', {
        bridge_a: b1,
        port_a: 'p-x',
        bridge_b: 'ctr-zz',
        port_b: 'p-y',
      })
    ).status === 404,
  );
  seen = await find();
  expect(
    'infra: ports patch appairés',
    seen.bridges
      .find((b) => b.name === b1)
      ?.ports.some((p) => p.name === 'p-ctr-a' && p.type === 'patch' && p.peer === 'p-ctr-b') ===
      true,
  );
  expect(
    'infra.put vm',
    ok(
      await call(infraUrl, 'PUT', `/vms/${vm}`, {
        id,
        bridge: b1,
        mac,
        ip: '10.99.0.2',
        vcpu: 1,
        memoire_mo: 256,
        disque_go: 1,
        image: process.env.CONTRACT_IMAGE ?? 'debian-12',
        port_name: 'v-ctr-vm',
      }),
    ),
  );
  expect('infra.start vm', (await call(infraUrl, 'POST', `/vms/${vm}/start`, {})).status === 202);
  for (
    let i = 0;
    i < 40 && (await find()).vms.find((v) => v.name === vm)?.state !== 'running';
    i += 1
  )
    await new Promise((r) => setTimeout(r, 500));
  expect(
    'infra: la vm démarre (id conservé)',
    (await find()).vms.find((v) => v.name === vm)?.state === 'running' &&
      (await find()).vms.find((v) => v.name === vm)?.id === id,
  );
  expect(
    'infra.attachment',
    ok(
      await call(infraUrl, 'PUT', `/vms/${vm}/attachment`, {
        bridge: b2,
        port_name: 'v-ctr-vm',
        mac,
      }),
    ),
  );
  expect(
    'infra: la vm est rattachée au second pont',
    (await find()).vms.find((v) => v.name === vm)?.bridge === b2,
  );
  expect('infra.stop vm', (await call(infraUrl, 'POST', `/vms/${vm}/stop`, {})).status === 202);
  for (
    let i = 0;
    i < 40 && (await find()).vms.find((v) => v.name === vm)?.state === 'running';
    i += 1
  )
    await new Promise((r) => setTimeout(r, 500));
  expect(
    'infra.delete attachment + vm + liens + ponts (idempotent)',
    (await call(infraUrl, 'DELETE', `/vms/${vm}/attachment`)).status === 204 &&
      (await call(infraUrl, 'DELETE', `/vms/${vm}`)).status === 204 &&
      (await call(infraUrl, 'DELETE', `/vms/${vm}`)).status === 204 &&
      (await call(infraUrl, 'DELETE', '/links/ctr-a-ctr-b?port_a=p-ctr-a&port_b=p-ctr-b'))
        .status === 204 &&
      (await call(infraUrl, 'DELETE', `/bridges/${b1}`)).status === 204 &&
      (await call(infraUrl, 'DELETE', `/bridges/${b2}`)).status === 204 &&
      (await call(infraUrl, 'DELETE', `/bridges/${b2}`)).status === 204,
  );
  seen = await find();
  expect(
    'infra: plus aucune ressource de test',
    !seen.bridges.some((b) => b.name.startsWith('ctr-')) &&
      !seen.vms.some((v) => v.name.startsWith('ctr-')),
    { bridges: seen.bridges.map((b) => b.name), vms: seen.vms.map((v) => v.name) },
  );
}

if (process.env.CONTRACT_SKIP_CONTROLLER !== '1') {
  process.stdout.write('Contrat du contrôleur…\n');
  await controllerContract();
}
if (process.env.CONTRACT_SKIP_INFRA !== '1') {
  process.stdout.write('Contrat de l’agent d’infrastructure…\n');
  await infraContract();
}
if (failures.length > 0) {
  process.stderr.write(
    `Contrat NON respecté (${failures.length}/${checks}) :\n${failures.map((item) => `  - ${item}`).join('\n')}\n`,
  );
  process.exit(1);
}
process.stdout.write(
  `Contrat respecté : ${checks} vérifications${mutate ? ' (avec écritures)' : ' (lecture seule)'}.\n`,
);
