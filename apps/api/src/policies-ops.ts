import { cookieForRule } from '@sdn/netmodel';
import { controllerClient } from './integrations.js';
import { sequelize } from './db.js';
import { applyFlow, jsonObject, rows, type FlowRow } from './infra-helpers.js';

/** Meter OpenFlow demandé par un modèle (limitation de débit). */
export type PolicyMeter = {
  switch_id: string;
  meter_id: number;
  rate_kbps: number;
  burst_kb: number;
};
export const metersOf = (params: Record<string, unknown>): PolicyMeter[] =>
  Array.isArray(params.meters) ? (params.meters as PolicyMeter[]) : [];
const ignore404 = (error: unknown): void => {
  if (!(error instanceof Error && error.message === 'ADAPTER_404')) throw error;
};
const dpid = async (switchId: string): Promise<string | undefined> =>
  (await rows<{ dpid: string }>('SELECT dpid FROM switches WHERE id=:id', { id: switchId }))[0]
    ?.dpid;

export async function putMeters(meters: PolicyMeter[]): Promise<void> {
  for (const meter of meters) {
    const target = await dpid(meter.switch_id);
    if (!target) throw new Error('SWITCH_NOT_FOUND');
    await controllerClient.request(`/switches/${target}/meters/${meter.meter_id}`, {
      method: 'PUT',
      body: JSON.stringify({ rate_kbps: meter.rate_kbps, burst_kb: meter.burst_kb }),
    });
  }
}
export async function deleteMeters(meters: PolicyMeter[]): Promise<void> {
  for (const meter of meters) {
    const target = await dpid(meter.switch_id);
    if (target)
      await controllerClient
        .request(`/switches/${target}/meters/${meter.meter_id}`, { method: 'DELETE' })
        .catch(ignore404);
  }
}
/** Retire le flux du contrôleur sans toucher à la base (la base suit après vérification). */
export async function removeFlowFromController(flow: FlowRow): Promise<void> {
  const target = await dpid(flow.switch_id);
  if (target)
    await controllerClient
      .request(`/switches/${target}/flows/${cookieForRule(flow.id)}`, { method: 'DELETE' })
      .catch(ignore404);
}
export async function flowPresent(flow: FlowRow): Promise<boolean> {
  const target = await dpid(flow.switch_id);
  if (!target) return false;
  const observed = await controllerClient.request<Array<{ cookie: string }>>(
    `/switches/${target}/flows`,
  );
  return observed.some(
    (item) => item.cookie.toLowerCase() === cookieForRule(flow.id).toLowerCase(),
  );
}
export const markDeleted = async (flow: FlowRow): Promise<void> => {
  await sequelize.query(
    "UPDATE regles_flux SET etat='supprime', statut_sync='applique', modifie_le=NOW(3) WHERE id=:id",
    { replacements: { id: flow.id } },
  );
};
export const instanceFlows = (instance: unknown): Promise<FlowRow[]> =>
  rows<FlowRow>(
    "SELECT * FROM regles_flux WHERE instance_politique_id=:instance AND etat<>'supprime' ORDER BY id",
    { instance: String(instance) },
  );

/** Retrait d'une instance (RG3/RG4) : contrôleur d'abord, base seulement après vérification. */
export async function removeInstanceOnController(params: Record<string, unknown>): Promise<void> {
  for (const flow of (await instanceFlows(params.instance_id)).reverse())
    await removeFlowFromController(flow);
  await deleteMeters(metersOf(params));
}
export async function verifyInstanceRemoved(params: Record<string, unknown>): Promise<void> {
  const flows = await instanceFlows(params.instance_id);
  for (const flow of flows)
    if (await flowPresent(flow)) throw new Error('VERIFICATION_FAILED:flow_present');
  for (const flow of flows) await markDeleted(flow);
}
export async function restoreInstanceOnController(params: Record<string, unknown>): Promise<void> {
  await putMeters(metersOf(params));
  for (const flow of await instanceFlows(params.instance_id)) await applyFlow(flow);
}
export const parametersOf = (value: unknown): Record<string, unknown> =>
  (jsonObject(value) ?? {}) as Record<string, unknown>;
