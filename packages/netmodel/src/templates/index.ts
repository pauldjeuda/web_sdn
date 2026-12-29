import type { RuleSpec } from '../types.js';

export type MeterReq = { switch_id: string; meter_id: number; rate_kbps: number; burst_kb: number };
export type PolicyResult = { regles: RuleSpec[]; meters: MeterReq[] };
export type MachineRef = { id: string; switch_id: string; mac: string };
const normal = [{ type: 'output', port: 'NORMAL' }] as const;
function machineById(machines: MachineRef[], id: string): MachineRef {
  const machine = machines.find((item) => item.id === id);
  if (!machine) throw new Error(`Machine introuvable: ${id}`);
  return machine;
}
export function compileIsolation(
  params: { machines: string[]; mode: 'totale' | 'groupe' },
  machines: MachineRef[],
): PolicyResult {
  if (params.machines.length < 1 || params.machines.length > 20)
    throw new Error('Le modèle accepte de 1 à 20 machines.');
  const selected = params.machines.map((id) => machineById(machines, id));
  const regles: RuleSpec[] = [];
  for (const machine of selected) {
    for (const [direction, criteria] of [
      ['source', { eth_src: machine.mac.toLowerCase() }],
      ['destination', { eth_dst: machine.mac.toLowerCase() }],
    ] as const) {
      regles.push({
        switch_id: machine.switch_id,
        nom: `isolation-${machine.id}-${direction}`,
        priorite: 600,
        table_id: 0,
        criteres: criteria,
        actions: [{ type: 'drop' }],
      });
    }
  }
  if (params.mode === 'groupe') {
    // Le trafic du groupe doit être autorisé sur le switch de la source ET sur celui de la destination
    // (les règles de blocage « vers » une machine sont posées sur son propre switch : isolation inter-switchs).
    for (const source of selected)
      for (const destination of selected) {
        if (source.id === destination.id) continue;
        for (const switchId of new Set([source.switch_id, destination.switch_id])) {
          regles.push({
            switch_id: switchId,
            nom: `groupe-${source.id}-${destination.id}`,
            priorite: 650,
            table_id: 0,
            criteres: { eth_src: source.mac.toLowerCase(), eth_dst: destination.mac.toLowerCase() },
            actions: [...normal],
          });
        }
      }
  }
  return { regles, meters: [] };
}
export type FirewallRule = {
  sens: 'entrant' | 'sortant';
  protocole: 'tcp' | 'udp' | 'icmp' | 'tous';
  port?: number | undefined;
  distant_cidr?: string | undefined;
  action: 'autoriser' | 'bloquer';
};
export function compileFirewall(
  params: { machine: string; politique_defaut: 'bloquer' | 'autoriser'; regles: FirewallRule[] },
  machines: MachineRef[],
): PolicyResult {
  const machine = machineById(machines, params.machine);
  const regles: RuleSpec[] = params.regles.map((rule, index) => {
    const criteres: RuleSpec['criteres'] =
      rule.sens === 'entrant'
        ? { eth_dst: machine.mac.toLowerCase() }
        : { eth_src: machine.mac.toLowerCase() };
    if (rule.protocole === 'tcp') {
      criteres.ip_proto = 6;
      if (rule.port) criteres.tcp_dst = rule.port;
    }
    if (rule.protocole === 'udp') {
      criteres.ip_proto = 17;
      if (rule.port) criteres.udp_dst = rule.port;
    }
    if (rule.protocole === 'icmp') criteres.ip_proto = 1;
    if (rule.distant_cidr) {
      criteres.eth_type = 0x0800;
      criteres[rule.sens === 'entrant' ? 'ipv4_src' : 'ipv4_dst'] = rule.distant_cidr;
    }
    if (criteres.ip_proto !== undefined) criteres.eth_type = 0x0800;
    return {
      switch_id: machine.switch_id,
      nom: `pare-feu-${machine.id}-${index + 1}`,
      priorite: 460 - index,
      table_id: 0,
      criteres,
      actions: rule.action === 'bloquer' ? [{ type: 'drop' }] : [...normal],
    };
  });
  if (params.politique_defaut === 'bloquer') {
    for (const [direction, field] of [
      ['entrant', 'eth_dst'],
      ['sortant', 'eth_src'],
    ] as const) {
      regles.push({
        switch_id: machine.switch_id,
        nom: `pare-feu-defaut-${direction}-${machine.id}`,
        priorite: 410,
        table_id: 0,
        criteres: { [field]: machine.mac.toLowerCase() },
        actions: [{ type: 'drop' }],
      });
      regles.push({
        switch_id: machine.switch_id,
        nom: `pare-feu-arp-${direction}-${machine.id}`,
        priorite: 420,
        table_id: 0,
        criteres: { eth_type: 0x0806, [field]: machine.mac.toLowerCase() },
        actions: [...normal],
      });
    }
  }
  return { regles, meters: [] };
}
export function compileRateLimit(
  params: {
    machine: string;
    debit_max_kbps: number;
    sens: 'entrant' | 'sortant' | 'les_deux';
    rafale_kb?: number | undefined;
    meter_id: number;
  },
  machines: MachineRef[],
): PolicyResult {
  if (
    !Number.isInteger(params.debit_max_kbps) ||
    params.debit_max_kbps < 64 ||
    params.debit_max_kbps > 1_000_000
  )
    throw new Error('Débit hors bornes.');
  const machine = machineById(machines, params.machine);
  const meterId = params.meter_id;
  // Le débit de la source l'emporte sur celui de la destination (priorité plus haute) : un paquet ne passe que par un seul meter.
  const common = { switch_id: machine.switch_id, table_id: 0 };
  const regles: RuleSpec[] = [];
  if (params.sens !== 'entrant')
    regles.push({
      ...common,
      priorite: 310,
      nom: `limite-sortante-${machine.id}`,
      criteres: { eth_src: machine.mac.toLowerCase() },
      actions: [{ type: 'meter', meter_id: meterId }, ...normal],
    });
  if (params.sens !== 'sortant')
    regles.push({
      ...common,
      priorite: 300,
      nom: `limite-entrante-${machine.id}`,
      criteres: { eth_dst: machine.mac.toLowerCase() },
      actions: [{ type: 'meter', meter_id: meterId }, ...normal],
    });
  return {
    regles,
    meters: [
      {
        switch_id: machine.switch_id,
        meter_id: meterId,
        rate_kbps: params.debit_max_kbps,
        burst_kb: params.rafale_kb ?? Math.max(8, Math.floor(params.debit_max_kbps / 8)),
      },
    ],
  };
}
