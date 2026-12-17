import { randomUUID } from 'node:crypto';
import type { ObservedFlow } from '@sdn/shared';

export type SimPort = { port_no: number; name: string; mac: string; state: 'up' | 'down'; type: string; peer?: string };
export type SimBridge = { id: string; name: string; dpid: string; controller: string; fail_mode: string; protocols: string[]; ports: SimPort[]; connected: boolean; connected_at: string | null };
export type SimVm = { id: string; name: string; state: 'defined' | 'running' | 'shutoff'; mac: string; bridge: string | null; port: string | null; vcpu: number; memoire_mo: number; disque_go: number; image: string; ip: string; port_no: number | null };
export type Fault = { id: string; kind: string; params: Record<string, unknown>; remaining?: number };
export type SimulatorState = {
  startedAt: string; bridges: Map<string, SimBridge>; vms: Map<string, SimVm>;
  flows: Map<string, Map<string, ObservedFlow>>; meters: Map<string, Map<number, { rate_kbps: number; burst_kb: number }>>;
  faults: Fault[]; latencyMs: number; serial: number; traffic: Array<{ src: string; dst: string; mbps: number }>;
};
export function createState(): SimulatorState {
  const state: SimulatorState = { startedAt: new Date().toISOString(), bridges: new Map(), vms: new Map(), flows: new Map(), meters: new Map(), faults: [], latencyMs: Number(process.env.SIM_LATENCY_MS ?? 100), serial: 1, traffic: [] };
  const hostId = '30000000-0000-4000-8000-000000000001';
  for (let i = 1; i <= 3; i += 1) {
    const name = `s${i}`;
    state.bridges.set(name, { id: `20000000-0000-4000-8000-${String(i).padStart(12, '0')}`, name, dpid: `000000000000000${i}`, controller: 'tcp:simulator:6653', fail_mode: 'secure', protocols: ['OpenFlow13'], ports: [], connected: true, connected_at: new Date().toISOString() });
    state.flows.set(name, new Map()); state.meters.set(name, new Map());
  }
  state.bridges.get('s1')?.ports.push({ port_no: 1, name: 'p-s1-s2', mac: '02:00:00:00:01:01', state: 'up', type: 'patch', peer: 'p-s2-s1' });
  state.bridges.get('s2')?.ports.push({ port_no: 1, name: 'p-s2-s1', mac: '02:00:00:00:02:01', state: 'up', type: 'patch', peer: 'p-s1-s2' });
  state.bridges.get('s2')?.ports.push({ port_no: 2, name: 'p-s2-s3', mac: '02:00:00:00:02:02', state: 'up', type: 'patch', peer: 'p-s3-s2' });
  state.bridges.get('s3')?.ports.push({ port_no: 1, name: 'p-s3-s2', mac: '02:00:00:00:03:01', state: 'up', type: 'patch', peer: 'p-s2-s3' });
  for (let i = 1; i <= 6; i += 1) {
    const switchName = `s${Math.ceil(i / 2)}`;
    const portNo = (state.bridges.get(switchName)?.ports.length ?? 0) + 1;
    const vm: SimVm = { id: `40000000-0000-4000-8000-${String(i).padStart(12, '0')}`, name: `vm${i}`, state: 'running', mac: `02:00:00:00:10:${i.toString(16).padStart(2, '0')}`, bridge: switchName, port: `v${i}`, vcpu: 2, memoire_mo: 2048, disque_go: 20, image: 'debian-12', ip: `10.10.0.${10 + i}`, port_no: portNo };
    state.vms.set(vm.name, vm);
    state.bridges.get(switchName)?.ports.push({ port_no: portNo, name: vm.port ?? `v${i}`, mac: vm.mac, state: 'up', type: 'vm' });
  }
  for (const bridge of state.bridges.values()) {
    state.flows.get(bridge.name)?.set('0x53444e0000000000', { cookie: '0x53444e0000000000', table_id: 0, priority: 0, match: {}, actions: [{ type: 'output', port: 'NORMAL' }], packet_count: 0, byte_count: 0, duration_sec: 0 });
  }
  void hostId;
  return state;
}
export function nextPort(state: SimulatorState, bridge: string): number {
  const ports = state.bridges.get(bridge)?.ports ?? [];
  return ports.reduce((max, port) => Math.max(max, port.port_no), 0) + 1;
}
export function addFault(state: SimulatorState, kind: string, params: Record<string, unknown>): Fault {
  const fault = { id: randomUUID(), kind, params, ...(kind === 'fail_next' ? { remaining: Number(params.count ?? 1) } : {}) };
  state.faults.push(fault);
  if (kind === 'latency') state.latencyMs = Number(params.ms ?? state.latencyMs);
  if (kind === 'switch_disconnect') {
    const bridgeName = String(params.switch ?? params.name ?? ''); const bridge = state.bridges.get(bridgeName);
    if (bridge) bridge.connected = false;
  }
  if (kind === 'link_down') {
    const portName = String(params.link ?? params.name ?? '');
    for (const bridge of state.bridges.values()) for (const port of bridge.ports) if (port.name === portName || port.peer === portName) port.state = 'down';
  }
  if (kind === 'controller_restart') {
    state.startedAt = new Date().toISOString();
    if (params.keep_flows === false) for (const flows of state.flows.values()) flows.clear();
    for (const bridge of state.bridges.values()) { bridge.connected = true; bridge.connected_at = new Date().toISOString(); }
  }
  if (kind === 'drift_remove_flow') state.flows.get(String(params.switch ?? 's1'))?.delete(String(params.cookie ?? '0x53444e0000000000'));
  if (kind === 'vm_crash') { const vm = state.vms.get(String(params.vm ?? '')); if (vm) vm.state = 'shutoff'; }
  return fault;
}

export type ObservedLink = { src: { dpid: string; port_no: number }; dst: { dpid: string; port_no: number }; state: 'up' | 'down' };
/** Liens inter-switchs observés : une entrée par paire de ports « patch » appairés (le nom de port le plus petit sert d’ancre). */
export function listLinks(state: SimulatorState): ObservedLink[] {
  const links: ObservedLink[] = [];
  for (const bridge of state.bridges.values()) {
    for (const port of bridge.ports) {
      if (port.type !== 'patch' || !port.peer || !(port.name < port.peer)) continue;
      const peerBridge = [...state.bridges.values()].find((item) => item.ports.some((candidate) => candidate.name === port.peer));
      const peerPort = peerBridge?.ports.find((candidate) => candidate.name === port.peer);
      if (peerBridge && peerPort) {
        links.push({ src: { dpid: bridge.dpid, port_no: port.port_no }, dst: { dpid: peerBridge.dpid, port_no: peerPort.port_no }, state: port.state === 'up' && peerPort.state === 'up' ? 'up' : 'down' });
      }
    }
  }
  return links;
}
