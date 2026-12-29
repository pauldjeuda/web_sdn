import express, { type Request, type Response, type NextFunction } from 'express';
import {
  createState,
  addFault,
  nextPort,
  listLinks,
  deleteFlow,
  type SimulatorState,
} from './state.js';
import { evaluatePath, type NetworkModel } from '@sdn/netmodel';
import type { ObservedFlow } from '@sdn/shared';

const app = express();
const state = createState();
const portCounters = new Map<string, { rx: number; tx: number; at: number }>();
const token = process.env.ADAPTER_TOKEN ?? 'replace-this-development-token';
app.disable('x-powered-by');
app.use(express.json({ limit: '256kb', strict: true }));
app.use((req, res, next) => {
  if (
    !req.path.startsWith('/sim') &&
    req.path !== '/health' &&
    req.get('authorization') !== `Bearer ${token}`
  )
    return res.status(401).json({ code: 'UNAUTHORIZED' });
  const base = state.latencyMs;
  if (req.path.startsWith('/controller') || req.path.startsWith('/infra')) {
    state.serial += 1;
    const jitter = ((state.serial * 37) % 41) - 20;
    const delay = Math.max(0, Math.round(base * (1 + jitter / 100)));
    return setTimeout(() => next(), delay);
  }
  return next();
});

function maybeFail(req: Request, res: Response): boolean {
  if (state.faults.some((fault) => fault.kind === 'partition')) {
    res.status(503).json({ code: 'ADAPTER_UNAVAILABLE', detail: 'Partition simulée.' });
    return true;
  }
  const lastPathPart = req.path.split('/').filter(Boolean).at(-1);
  const operationTargetMatches = (target: unknown): boolean =>
    target === undefined ||
    String(target) === lastPathPart ||
    String(target) === req.path ||
    (target === 'putFlow' && req.method === 'PUT' && req.path.includes('/flows/')) ||
    (target === 'deleteFlow' && req.method === 'DELETE' && req.path.includes('/flows/')) ||
    (target === 'startVm' && req.method === 'POST' && req.path.endsWith('/start'));
  const nextFailure = state.faults.find(
    (fault) =>
      fault.kind === 'fail_next' &&
      fault.remaining !== undefined &&
      fault.remaining > 0 &&
      operationTargetMatches(fault.params.target),
  );
  if (nextFailure) {
    nextFailure.remaining = (nextFailure.remaining ?? 1) - 1;
    res.status(500).json({ code: 'SIMULATED_FAILURE', detail: 'Panne injectée.' });
    return true;
  }
  const endpoint = state.faults.find(
    (fault) =>
      fault.kind === 'fail_endpoint' &&
      typeof fault.params.path === 'string' &&
      req.path.includes(String(fault.params.path).replaceAll('*', '')),
  );
  if (endpoint) {
    res.status(500).json({ code: 'SIMULATED_FAILURE', detail: 'Panne injectée.' });
    return true;
  }
  return false;
}
function authorizeFaults(req: Request, res: Response, next: NextFunction): void {
  if (!maybeFail(req, res)) next();
}
app.use('/controller', authorizeFaults);
app.use('/infra', authorizeFaults);

app.get('/health', (_req, res) => res.json({ status: 'ok', version: '0.1.0' }));
app.get('/controller/health', (_req, res) =>
  res.json({ status: 'ok', version: '0.1.0', started_at: state.startedAt, openflow: '1.3' }),
);
app.get('/controller/switches', (_req, res) =>
  res.json(
    [...state.bridges.values()].map((bridge) => ({
      dpid: bridge.dpid,
      connected: bridge.connected,
      connected_at: bridge.connected_at,
      ports: bridge.ports.map(({ port_no, name, mac, state: portState }) => ({
        port_no,
        name,
        mac,
        state: portState,
      })),
    })),
  ),
);
app.get('/controller/links', (_req, res) => {
  res.json(listLinks(state));
});
app.get('/controller/switches/:dpid/flows', (req, res) => {
  const bridge = [...state.bridges.values()].find((item) => item.dpid === req.params.dpid);
  if (!bridge?.connected) return res.status(404).json({ code: 'SWITCH_NOT_CONNECTED' });
  res.json([...(state.flows.get(bridge.name)?.values() ?? [])]);
});
app.put('/controller/switches/:dpid/flows/:cookie', (req, res) => {
  const bridge = [...state.bridges.values()].find((item) => item.dpid === req.params.dpid);
  if (!bridge?.connected) return res.status(404).json({ code: 'SWITCH_NOT_CONNECTED' });
  const body = req.body as Partial<ObservedFlow>;
  if (typeof body.priority !== 'number' || !body.match || !Array.isArray(body.actions))
    return res.status(422).json({ code: 'INVALID_FLOW' });
  const knownFields = new Set([
    'in_port',
    'eth_src',
    'eth_dst',
    'eth_type',
    'vlan_vid',
    'ip_proto',
    'ipv4_src',
    'ipv4_dst',
    'tcp_src',
    'tcp_dst',
    'udp_src',
    'udp_dst',
  ]);
  if (Object.keys(body.match).some((key) => !knownFields.has(key)))
    return res.status(422).json({ code: 'INVALID_MATCH_FIELD' });
  const cookie = String(req.params.cookie);
  const next: ObservedFlow = {
    cookie,
    table_id: Number(body.table_id ?? 0),
    priority: body.priority,
    match: body.match,
    actions: body.actions,
    packet_count: 0,
    byte_count: 0,
    duration_sec: 0,
  };
  state.flows.get(bridge.name)?.set(cookie, next);
  res.json({ status: 'ok' });
});
app.delete('/controller/switches/:dpid/flows/:cookie', (req, res) => {
  const bridge = [...state.bridges.values()].find((item) => item.dpid === req.params.dpid);
  if (bridge) deleteFlow(state.flows.get(bridge.name), String(req.params.cookie));
  res.status(204).end();
});
app.put('/controller/switches/:dpid/meters/:meterId', (req, res) => {
  const bridge = [...state.bridges.values()].find((item) => item.dpid === req.params.dpid);
  if (!bridge?.connected) return res.status(404).json({ code: 'SWITCH_NOT_CONNECTED' });
  state.meters.get(bridge.name)?.set(Number(req.params.meterId), {
    rate_kbps: Number(req.body.rate_kbps),
    burst_kb: Number(req.body.burst_kb),
  });
  res.json({ status: 'ok' });
});
app.delete('/controller/switches/:dpid/meters/:meterId', (req, res) => {
  const bridge = [...state.bridges.values()].find((item) => item.dpid === req.params.dpid);
  if (bridge) state.meters.get(bridge.name)?.delete(Number(req.params.meterId));
  res.status(204).end();
});
app.get('/controller/switches/:dpid/stats/ports', (req, res) => {
  const bridge = [...state.bridges.values()].find((item) => item.dpid === req.params.dpid);
  if (!bridge?.connected) return res.status(404).json({ code: 'SWITCH_NOT_CONNECTED' });
  // Trafic simulé : les compteurs s'accumulent au fil du temps à un débit propre à chaque port ; un port coupé n'avance plus.
  const now = Date.now();
  res.json(
    bridge.ports.map((port) => {
      const key = `${bridge.name}:${port.name}`;
      const counter = portCounters.get(key) ?? { rx: 0, tx: 0, at: now };
      if (port.state !== 'down') {
        const rate = 20_000 + (port.port_no % 7) * 15_000;
        const elapsed = (now - counter.at) / 1000;
        counter.rx += rate * 1.05 * elapsed;
        counter.tx += rate * 0.95 * elapsed;
      }
      counter.at = now;
      portCounters.set(key, counter);
      const rx = Math.round(counter.rx);
      const tx = Math.round(counter.tx);
      return {
        port_no: port.port_no,
        rx_packets: Math.round(rx / 500),
        tx_packets: Math.round(tx / 500),
        rx_bytes: rx,
        tx_bytes: tx,
        rx_dropped: 0,
        tx_dropped: 0,
        rx_errors: 0,
        tx_errors: 0,
        collected_at: new Date(now).toISOString(),
      };
    }),
  );
});

app.get('/infra/health', (_req, res) =>
  res.json({ status: 'ok', version: '0.1.0', mode: 'simulated', libvirt: false, ovs: false }),
);
app.get('/infra/inspect', (_req, res) =>
  res.json({
    bridges: [...state.bridges.values()].map(
      ({ name, dpid, controller, fail_mode, protocols, ports }) => ({
        name,
        dpid,
        controller,
        fail_mode,
        protocols,
        ports,
      }),
    ),
    vms: [...state.vms.values()].map((vm) => ({
      id: vm.id,
      name: vm.name,
      state: vm.state,
      mac: vm.mac,
      bridge: vm.bridge,
      port: vm.port,
      vcpu: vm.vcpu,
      memoire_mo: vm.memoire_mo,
    })),
    collected_at: new Date().toISOString(),
  }),
);
app.put('/infra/bridges/:name', (req, res) => {
  const name = String(req.params.name);
  let bridge = state.bridges.get(name);
  if (!bridge) {
    bridge = {
      id: crypto.randomUUID(),
      name,
      dpid:
        typeof req.body.dpid === 'string' && /^[0-9a-f]{16}$/.test(req.body.dpid)
          ? req.body.dpid
          : `000000000000${state.bridges.size.toString(16).padStart(4, '0')}`,
      controller: String(req.body.controller_target ?? 'tcp:127.0.0.1:6653'),
      fail_mode: String(req.body.fail_mode ?? 'secure'),
      protocols: [String(req.body.protocols ?? 'OpenFlow13')],
      ports: [],
      connected: false,
      connected_at: null,
    };
    state.bridges.set(name, bridge);
    state.flows.set(name, new Map());
    state.meters.set(name, new Map());
    setTimeout(() => {
      if (bridge) {
        bridge.connected = true;
        bridge.connected_at = new Date().toISOString();
      }
    }, 300);
  }
  res.json({ status: 'accepted' });
});
app.delete('/infra/bridges/:name', (req, res) => {
  state.bridges.delete(String(req.params.name));
  state.flows.delete(String(req.params.name));
  state.meters.delete(String(req.params.name));
  res.status(204).end();
});
app.put('/infra/links/:name', (req, res) => {
  const body = req.body as {
    bridge_a?: string;
    port_a?: string;
    bridge_b?: string;
    port_b?: string;
  };
  const a = state.bridges.get(String(body.bridge_a ?? ''));
  const b = state.bridges.get(String(body.bridge_b ?? ''));
  if (!a || !b || !body.port_a || !body.port_b || a === b)
    return res.status(404).json({ code: 'BRIDGE_NOT_FOUND' });
  if (!a.ports.some((port) => port.name === body.port_a))
    a.ports.push({
      port_no: nextPort(state, a.name),
      name: body.port_a,
      mac: `02:00:00:00:${a.dpid.slice(-2)}:${String(a.ports.length + 1).padStart(2, '0')}`,
      state: 'up',
      type: 'patch',
      peer: body.port_b,
    });
  if (!b.ports.some((port) => port.name === body.port_b))
    b.ports.push({
      port_no: nextPort(state, b.name),
      name: body.port_b,
      mac: `02:00:00:00:${b.dpid.slice(-2)}:${String(b.ports.length + 1).padStart(2, '0')}`,
      state: 'up',
      type: 'patch',
      peer: body.port_a,
    });
  res.json({ status: 'accepted' });
});
app.delete('/infra/links/:name', (req, res) => {
  const portA = String(req.query.port_a ?? '');
  const portB = String(req.query.port_b ?? '');
  for (const bridge of state.bridges.values())
    bridge.ports = bridge.ports.filter((port) => port.name !== portA && port.name !== portB);
  res.status(204).end();
});
app.put('/infra/vms/:name', (req, res) => {
  const name = String(req.params.name);
  const body = req.body as Record<string, unknown>;
  const bridge = String(body.bridge ?? '');
  if (!state.bridges.has(bridge)) return res.status(404).json({ code: 'BRIDGE_NOT_FOUND' });
  const previous = state.vms.get(name);
  const portNo = previous?.port_no ?? nextPort(state, bridge);
  const vm = {
    id: previous?.id ?? String(body.id ?? crypto.randomUUID()),
    name,
    state: previous?.state ?? ('defined' as const),
    mac: String(body.mac ?? '02:00:00:00:00:99'),
    bridge,
    port: String(body.port_name ?? `v-${name}`),
    vcpu: Number(body.vcpu ?? 1),
    memoire_mo: Number(body.memoire_mo ?? 512),
    disque_go: Number(body.disque_go ?? 10),
    image: String(body.image ?? 'debian-12'),
    ip: previous?.ip ?? String(body.ip ?? '10.10.0.99'),
    port_no: portNo,
  };
  state.vms.set(name, vm);
  const target = state.bridges.get(bridge);
  if (target && !target.ports.some((p) => p.name === vm.port))
    target.ports.push({
      port_no: portNo,
      name: vm.port ?? name,
      mac: vm.mac,
      state: 'up',
      type: 'vm',
    });
  res.json({ status: 'accepted' });
});
app.post('/infra/vms/:name/start', (req, res) => {
  const vm = state.vms.get(String(req.params.name));
  if (!vm) return res.status(404).json({ code: 'NOT_FOUND' });
  setTimeout(() => {
    vm.state = 'running';
  }, 500);
  res.status(202).end();
});
app.post('/infra/vms/:name/stop', (req, res) => {
  const vm = state.vms.get(String(req.params.name));
  if (!vm) return res.status(404).json({ code: 'NOT_FOUND' });
  setTimeout(() => {
    vm.state = 'shutoff';
  }, 200);
  res.status(202).end();
});
app.delete('/infra/vms/:name', (req, res) => {
  const vm = state.vms.get(String(req.params.name));
  if (vm?.bridge) {
    const bridge = state.bridges.get(vm.bridge);
    if (bridge) bridge.ports = bridge.ports.filter((port) => port.name !== vm.port);
  }
  state.vms.delete(String(req.params.name));
  res.status(204).end();
});
app.put('/infra/vms/:name/attachment', (req, res) => {
  const vm = state.vms.get(String(req.params.name));
  const bridge = String(req.body.bridge ?? '');
  if (!vm || !state.bridges.has(bridge)) return res.status(404).json({ code: 'NOT_FOUND' });
  vm.bridge = bridge;
  vm.port = String(req.body.port_name);
  vm.port_no = nextPort(state, bridge);
  res.json({ status: 'ok' });
});
app.delete('/infra/vms/:name/attachment', (req, res) => {
  const vm = state.vms.get(String(req.params.name));
  if (vm) {
    vm.bridge = null;
    vm.port = null;
    vm.port_no = null;
  }
  res.status(204).end();
});

app.post('/sim/traffic', (req, res) => {
  const body = req.body as { src: string; dst: string; mbps: number };
  state.traffic.push(body);
  res.status(201).json({ status: 'ok' });
});
app.post('/sim/faults', (req, res) => {
  const { kind, params } = req.body as { kind: string; params?: Record<string, unknown> };
  if (!kind) return res.status(422).json({ error: 'kind requis' });
  const fault = addFault(state, kind, params ?? {});
  res.status(201).json(fault);
});
app.delete('/sim/faults/:id', (req, res) => {
  const item = state.faults.find((fault) => fault.id === req.params.id);
  state.faults = state.faults.filter((fault) => fault.id !== req.params.id);
  if (item?.kind === 'latency') state.latencyMs = Number(process.env.SIM_LATENCY_MS ?? 100);
  if (item?.kind === 'partition')
    state.faults = state.faults.filter((fault) => fault.kind !== 'partition');
  if (item?.kind === 'switch_disconnect') {
    const switchName = String(item.params.switch ?? item.params.name ?? '');
    if (
      !state.faults.some(
        (fault) =>
          fault.kind === 'switch_disconnect' &&
          String(fault.params.switch ?? fault.params.name ?? '') === switchName,
      )
    ) {
      const bridge = state.bridges.get(switchName);
      if (bridge) {
        bridge.connected = true;
        bridge.connected_at = new Date().toISOString();
      }
    }
  }
  if (item?.kind === 'link_down') {
    const portName = String(item.params.link ?? item.params.name ?? '');
    if (
      !state.faults.some(
        (fault) =>
          fault.kind === 'link_down' &&
          String(fault.params.link ?? fault.params.name ?? '') === portName,
      )
    ) {
      for (const bridge of state.bridges.values())
        for (const port of bridge.ports)
          if (port.name === portName || port.peer === portName) port.state = 'up';
    }
  }
  res.status(204).end();
});
app.post('/sim/reset', (_req, res) => {
  const replacement = createState();
  Object.assign(state, replacement);
  res.json({ status: 'ok' });
});
app.get('/sim/probe', (req, res) => {
  const machines = [...state.vms.values()].map((vm) => ({
    id: vm.id,
    mac: vm.mac,
    switch_id: state.bridges.get(vm.bridge ?? '')?.id ?? '',
    etat: vm.state === 'running' ? ('demarree' as const) : ('arretee' as const),
  }));
  const switches = [...state.bridges.values()].map((bridge) => ({
    id: bridge.id,
    etat: bridge.connected ? ('actif' as const) : ('deconnecte' as const),
  }));
  const liens: Array<{ a: string; b: string; etat: 'actif' | 'en_panne' }> = [];
  const bridgeList = [...state.bridges.values()];
  for (const bridge of bridgeList)
    for (const port of bridge.ports)
      if (port.type === 'patch' && port.peer) {
        const peer = bridgeList.find((candidate) =>
          candidate.ports.some((p) => p.name === port.peer),
        );
        if (peer && bridge.name < peer.name)
          liens.push({
            a: bridge.id,
            b: peer.id,
            etat: port.state === 'up' ? 'actif' : 'en_panne',
          });
      }
  const regles = bridgeList.flatMap((bridge) =>
    [...(state.flows.get(bridge.name)?.values() ?? [])]
      .filter((flow) => flow.priority > 0)
      .map(
        (flow) =>
          ({
            switch_id: bridge.id,
            nom: flow.cookie,
            priorite: flow.priority,
            table_id: flow.table_id,
            criteres: flow.match,
            actions: flow.actions,
          }) as NetworkModel['regles'][number],
      ),
  );
  const model: NetworkModel = { machines, switches, liens, regles };
  const result = evaluatePath(model, {
    src: String(req.query.src ?? ''),
    dst: String(req.query.dst ?? ''),
    ...(req.query.proto ? { proto: Number(req.query.proto) as 1 | 6 | 17 } : {}),
    ...(req.query.port ? { port: Number(req.query.port) } : {}),
  });
  res.json(result);
});
app.get('/sim/state', (_req, res) =>
  res.json({
    bridges: [...state.bridges.values()],
    vms: [...state.vms.values()],
    faults: state.faults,
    latencyMs: state.latencyMs,
  }),
);

const port = Number(process.env.SIMULATOR_PORT ?? 9000);
app.listen(port, '0.0.0.0', () => process.stdout.write(`Simulateur SDN prêt sur :${port}\n`));

export { app, state };
