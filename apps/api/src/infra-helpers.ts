import { QueryTypes } from 'sequelize';
import { sequelize } from './db.js';
import { cookieForRule } from '@sdn/netmodel';
import { controllerClient, infraClient } from './integrations.js';
import { config } from './config.js';

export type MachineRow = {
  id: string;
  hote_id: string;
  switch_id: string | null;
  nom: string;
  etat: string;
  vcpu: number;
  memoire_mo: number;
  disque_go: number;
  image: string;
  adresse_mac: string;
  adresse_ip: string | null;
  port_ovs: string | null;
  dpid: string | null;
  switch_nom: string | null;
};
export type SimInspect = {
  bridges: Array<{ name: string; dpid: string; ports: Array<{ name: string; peer?: string }> }>;
  vms: Array<{
    id: string;
    name: string;
    state: string;
    bridge: string | null;
    mac: string;
    vcpu: number;
    memoire_mo: number;
  }>;
};
export class RefusedError extends Error {}

export function jsonObject<T>(value: T | string | null): T | null {
  if (value === null) return null;
  return typeof value === 'string' ? (JSON.parse(value) as T) : value;
}
export async function rows<T extends object>(
  sql: string,
  replacements: Record<string, unknown>,
): Promise<T[]> {
  return sequelize.query<T>(sql, { replacements, type: QueryTypes.SELECT });
}
export async function machineById(id: string): Promise<MachineRow> {
  const found = await rows<MachineRow>(
    `SELECT m.*, s.dpid, s.nom AS switch_nom FROM machines m LEFT JOIN switches s ON s.id=m.switch_id WHERE m.id=:id AND m.supprime_le IS NULL LIMIT 1`,
    { id },
  );
  if (!found[0]) throw new Error('MACHINE_NOT_FOUND');
  return found[0];
}
export async function inspect(): Promise<SimInspect> {
  return infraClient.request<SimInspect>('/inspect');
}
export async function waitForVm(
  id: string,
  expected: 'running' | 'shutoff' | 'absent',
): Promise<void> {
  // Simulé : réponse en quelques centaines de ms. Réel : l'arrêt ACPI d'une machine prend plusieurs secondes (VM_WAIT_MS).
  const interval = config.INFRA_MODE === 'simulated' ? 150 : 1000;
  for (
    let attempt = 0;
    attempt < Math.max(1, Math.ceil(config.VM_WAIT_MS / interval));
    attempt += 1
  ) {
    const current = await inspect();
    const vm = current.vms.find((candidate) => candidate.id === id);
    if ((expected === 'absent' && !vm) || (expected !== 'absent' && vm?.state === expected)) return;
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  throw new Error(`VERIFICATION_FAILED:${expected}`);
}
export async function putMachine(machine: MachineRow): Promise<void> {
  if (!machine.switch_nom) throw new Error('SWITCH_REQUIRED');
  await infraClient.request(`/vms/${encodeURIComponent(machine.nom)}`, {
    method: 'PUT',
    body: JSON.stringify({
      id: machine.id,
      bridge: machine.switch_nom,
      mac: machine.adresse_mac,
      ip: machine.adresse_ip,
      vcpu: machine.vcpu,
      memoire_mo: machine.memoire_mo,
      disque_go: machine.disque_go,
      image: machine.image,
      port_name: machine.port_ovs ?? `v-${machine.nom}`,
    }),
  });
}

export type FlowRow = {
  id: number;
  switch_id: string;
  nom: string;
  priorite: number;
  table_id: number;
  criteres: Record<string, unknown> | string;
  actions: Array<Record<string, unknown>> | string;
  etat: string;
  statut_sync: string;
};
export async function applyFlow(flow: FlowRow): Promise<void> {
  const rule = {
    id: String(flow.id),
    switch_id: flow.switch_id,
    nom: flow.nom,
    priorite: flow.priorite,
    table_id: flow.table_id,
    criteres: jsonObject(flow.criteres) ?? {},
    actions: jsonObject(flow.actions) ?? [],
  };
  const [switchRow] = await rows<{ dpid: string }>('SELECT dpid FROM switches WHERE id=:id', {
    id: flow.switch_id,
  });
  if (!switchRow) throw new Error('SWITCH_NOT_FOUND');
  await controllerClient.request(`/switches/${switchRow.dpid}/flows/${cookieForRule(flow.id)}`, {
    method: 'PUT',
    body: JSON.stringify({
      table_id: flow.table_id,
      priority: flow.priorite,
      match: rule.criteres,
      actions: rule.actions,
    }),
  });
  const observed = await controllerClient.request<Array<{ cookie: string }>>(
    `/switches/${switchRow.dpid}/flows`,
  );
  if (
    !observed.some(
      (candidate) => candidate.cookie.toLowerCase() === cookieForRule(flow.id).toLowerCase(),
    )
  )
    throw new Error('VERIFICATION_FAILED:flow_missing');
  await sequelize.query(
    "UPDATE regles_flux SET etat='applique', statut_sync='applique', modifie_le=NOW(3) WHERE id=:id",
    { replacements: { id: flow.id } },
  );
}

export async function deleteFlowSafe(flow: FlowRow): Promise<void> {
  const [sw] = await rows<{ dpid: string }>('SELECT dpid FROM switches WHERE id=:id', {
    id: flow.switch_id,
  });
  if (sw)
    await controllerClient
      .request(`/switches/${sw.dpid}/flows/${cookieForRule(flow.id)}`, { method: 'DELETE' })
      .catch((error: unknown) => {
        if (!(error instanceof Error && error.message === 'ADAPTER_404')) throw error;
      });
  await sequelize.query(
    "UPDATE regles_flux SET etat='supprime', statut_sync='applique', modifie_le=NOW(3) WHERE id=:id",
    { replacements: { id: flow.id } },
  );
}
