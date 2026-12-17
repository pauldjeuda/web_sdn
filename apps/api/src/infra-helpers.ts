import { QueryTypes } from 'sequelize';
import { sequelize } from './db.js';
import { infraClient } from './integrations.js';

export type MachineRow = { id: string; hote_id: string; switch_id: string | null; nom: string; etat: string; vcpu: number; memoire_mo: number; disque_go: number; image: string; adresse_mac: string; adresse_ip: string | null; port_ovs: string | null; dpid: string | null; switch_nom: string | null };
export type SimInspect = { bridges: Array<{ name: string; dpid: string; ports: Array<{ name: string; peer?: string }> }>; vms: Array<{ id: string; name: string; state: string; bridge: string | null; mac: string; vcpu: number; memoire_mo: number }> };
export class RefusedError extends Error {}

export function jsonObject<T>(value: T | string | null): T | null {
  if (value === null) return null;
  return typeof value === 'string' ? JSON.parse(value) as T : value;
}
export async function rows<T extends object>(sql: string, replacements: Record<string, unknown>): Promise<T[]> {
  return sequelize.query<T>(sql, { replacements, type: QueryTypes.SELECT });
}
export async function machineById(id: string): Promise<MachineRow> {
  const found = await rows<MachineRow>(
    `SELECT m.*, s.dpid, s.nom AS switch_nom FROM machines m LEFT JOIN switches s ON s.id=m.switch_id WHERE m.id=:id AND m.supprime_le IS NULL LIMIT 1`, { id },
  );
  if (!found[0]) throw new Error('MACHINE_NOT_FOUND');
  return found[0];
}
export async function inspect(): Promise<SimInspect> { return infraClient.request<SimInspect>('/inspect'); }
export async function waitForVm(id: string, expected: 'running' | 'shutoff' | 'absent'): Promise<void> {
  for (let attempt = 0; attempt < 18; attempt += 1) {
    const current = await inspect();
    const vm = current.vms.find((candidate) => candidate.id === id);
    if ((expected === 'absent' && !vm) || (expected !== 'absent' && vm?.state === expected)) return;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`VERIFICATION_FAILED:${expected}`);
}
export async function putMachine(machine: MachineRow): Promise<void> {
  if (!machine.switch_nom) throw new Error('SWITCH_REQUIRED');
  await infraClient.request(`/vms/${encodeURIComponent(machine.nom)}`, { method: 'PUT', body: JSON.stringify({ id: machine.id, bridge: machine.switch_nom, mac: machine.adresse_mac, ip: machine.adresse_ip, vcpu: machine.vcpu, memoire_mo: machine.memoire_mo, disque_go: machine.disque_go, image: machine.image, port_name: machine.port_ovs ?? `v-${machine.nom}` }) });
}

