import type { NetworkModel, ProbePacket, ProbeResult, RuleSpec } from './types.js';
import { matches } from './match.js';

function accessSwitch(model: NetworkModel, machineId: string): string | undefined {
  return model.machines.find((m) => m.id === machineId)?.switch_id;
}
function shortestPath(model: NetworkModel, start: string, finish: string): string[] | undefined {
  const available = new Set(model.switches.filter((s) => s.etat === 'actif').map((s) => s.id));
  if (!available.has(start) || !available.has(finish)) return undefined;
  const queue: string[][] = [[start]];
  const seen = new Set([start]);
  while (queue.length) {
    const path = queue.shift();
    if (!path) continue;
    const current = path[path.length - 1];
    if (current === finish) return path;
    for (const link of model.liens.filter((l) => l.etat === 'actif')) {
      const next = link.a === current ? link.b : link.b === current ? link.a : undefined;
      if (next && available.has(next) && !seen.has(next)) {
        seen.add(next);
        queue.push([...path, next]);
      }
    }
  }
  return undefined;
}
function packetFor(
  model: NetworkModel,
  packet: ProbePacket,
):
  | {
      eth_src: string;
      eth_dst: string;
      eth_type?: number;
      ip_proto?: number;
      tcp_dst?: number;
      udp_dst?: number;
    }
  | undefined {
  const src = model.machines.find((m) => m.id === packet.src);
  const dst = model.machines.find((m) => m.id === packet.dst);
  if (!src || !dst) return undefined;
  return {
    eth_src: src.mac.toLowerCase(),
    eth_dst: dst.mac.toLowerCase(),
    ...(packet.proto ? { eth_type: 0x0800, ip_proto: packet.proto } : {}),
    ...(packet.proto === 6 && packet.port ? { tcp_dst: packet.port } : {}),
    ...(packet.proto === 17 && packet.port ? { udp_dst: packet.port } : {}),
  };
}
export function evaluatePath(model: NetworkModel, packet: ProbePacket): ProbeResult {
  const start = accessSwitch(model, packet.src);
  const finish = accessSwitch(model, packet.dst);
  const networkPacket = packetFor(model, packet);
  if (!start || !finish || !networkPacket)
    return { allowed: false, reason: 'UNKNOWN_MACHINE', path: [] };
  const path = shortestPath(model, start, finish);
  if (!path) return { allowed: false, reason: 'NO_PATH', path: [] };
  for (const switchId of path) {
    const matching = model.regles
      .filter((r) => r.switch_id === switchId && matches(r.criteres, networkPacket))
      .sort(
        (a, b) => b.priorite - a.priorite || String(a.id ?? '').localeCompare(String(b.id ?? '')),
      );
    const rule = matching[0];
    if (!rule) continue;
    if (rule.actions.some((a) => a.type === 'drop'))
      return { allowed: false, blockedAt: switchId, reason: 'RULE_DROP', path };
    const output = rule.actions.find((a) => a.type === 'output');
    if (
      output &&
      output.type === 'output' &&
      output.port !== 'NORMAL' &&
      output.port !== 'FLOOD' &&
      output.port !== 'CONTROLLER' &&
      output.port !== 'IN_PORT'
    ) {
      const expected =
        model.portMap?.[`${switchId}:${path[path.indexOf(switchId) + 1] ?? packet.dst}`];
      if (expected === undefined)
        return { allowed: true, reason: 'UNCERTAIN_PORT_MAP', path, uncertain: true };
      if (output.port !== expected)
        return { allowed: false, blockedAt: switchId, reason: 'REDIRECTED', path };
    }
  }
  return { allowed: true, path };
}
export function computeImpact(
  before: NetworkModel,
  after: NetworkModel,
): Array<{ src: string; dst: string; avant: boolean; apres: boolean }> {
  const ids = after.machines.map((m) => m.id).slice(0, 50);
  const changes: Array<{ src: string; dst: string; avant: boolean; apres: boolean }> = [];
  for (const src of ids)
    for (const dst of ids) {
      if (src === dst) continue;
      const oldValue = evaluatePath(before, { src, dst }).allowed;
      const newValue = evaluatePath(after, { src, dst }).allowed;
      if (oldValue !== newValue) changes.push({ src, dst, avant: oldValue, apres: newValue });
    }
  return changes;
}
export function selectRule(
  rules: RuleSpec[],
  switchId: string,
  packet: Parameters<typeof matches>[1],
): RuleSpec | undefined {
  return rules
    .filter((r) => r.switch_id === switchId && matches(r.criteres, packet))
    .sort((a, b) => b.priorite - a.priorite)[0];
}
