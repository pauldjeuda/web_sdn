import { cookieForRule, detectConflicts, protectsManagement, type RuleSpec } from '@sdn/netmodel';
import { controllerClient } from './integrations.js';
import { sequelize } from './db.js';
import { RefusedError, applyFlow, rows, type FlowRow } from './infra-helpers.js';
import { loadActiveRules, toRuleSpec } from './network-model.js';
import { config } from './config.js';

/**
 * Opérations sur les règles manuelles (CU5) : `appliquer_regle` et `supprimer_regle`.
 * RG3 : validation (RG5 + conflits) refaite côté worker, sous verrou, juste avant l'application.
 */
export type FlowOperation = {
  id: string;
  type: string;
  cible_id: string;
  parametres: Record<string, unknown> | string;
};
// `defaire_regle` n'est jamais enregistrée : c'est l'inverse d'`appliquer_regle` utilisé par le retour arrière (la règle redevient un brouillon).
export const FLOW_TYPES = ['appliquer_regle', 'supprimer_regle', 'defaire_regle'] as const;
export const isFlowType = (type: string): boolean =>
  (FLOW_TYPES as readonly string[]).includes(type);
export const protectedConfig = {
  cidrs: ['127.0.0.0/8', ...config.MANAGEMENT_CIDRS],
  ports: config.MANAGEMENT_PORTS,
};
const ignore404 = (error: unknown): void => {
  if (!(error instanceof Error && error.message === 'ADAPTER_404')) throw error;
};

async function flowById(id: string): Promise<FlowRow> {
  const [flow] = await rows<FlowRow>('SELECT * FROM regles_flux WHERE id=:id LIMIT 1', { id });
  if (!flow || flow.etat === 'supprime') throw new RefusedError('FLOW_NOT_FOUND');
  return flow;
}
async function dpidOf(switchId: string): Promise<string> {
  const [sw] = await rows<{ dpid: string }>(
    'SELECT dpid FROM switches WHERE id=:id AND supprime_le IS NULL',
    { id: switchId },
  );
  if (!sw) throw new RefusedError('SWITCH_NOT_FOUND');
  return sw.dpid;
}
async function observed(flow: FlowRow): Promise<boolean> {
  const list = await controllerClient.request<Array<{ cookie: string }>>(
    `/switches/${await dpidOf(flow.switch_id)}/flows`,
  );
  return list.some((item) => item.cookie.toLowerCase() === cookieForRule(flow.id).toLowerCase());
}

export const lockTargetsFlow = async (item: FlowOperation): Promise<Array<[string, string]>> => {
  const [flow] = await rows<{ switch_id: string }>(
    'SELECT switch_id FROM regles_flux WHERE id=:id',
    { id: item.cible_id },
  );
  return [
    ['regles_flux', item.cible_id],
    ...(flow ? [['regles_switch', flow.switch_id] as [string, string]] : []),
  ];
};

export async function validateFlow(item: FlowOperation): Promise<void> {
  const flow = await flowById(item.cible_id);
  await dpidOf(flow.switch_id);
  if (item.type === 'supprimer_regle' || item.type === 'defaire_regle') {
    if (flow.etat === 'brouillon') throw new RefusedError('FLOW_NOT_APPLIED');
    return;
  }
  if (flow.etat === 'applique') throw new RefusedError('FLOW_ALREADY_APPLIED');
  const { id: _id, ...rule } = toRuleSpec(flow);
  if (!protectsManagement(rule, protectedConfig))
    throw new RefusedError('RULE_PROTECTED_MANAGEMENT');
  const blocking = detectConflicts(rule, await loadActiveRules(flow.switch_id, flow.id)).find(
    (conflict) => conflict.severity === 'bloquant',
  );
  if (blocking) throw new RefusedError(blocking.code);
}
export async function applyFlowOperation(item: FlowOperation): Promise<void> {
  const flow = await flowById(item.cible_id);
  if (item.type === 'appliquer_regle') {
    await applyFlow(flow);
    return;
  }
  await controllerClient
    .request(`/switches/${await dpidOf(flow.switch_id)}/flows/${cookieForRule(flow.id)}`, {
      method: 'DELETE',
    })
    .catch(ignore404);
}
export async function verifyFlowOperation(item: FlowOperation): Promise<void> {
  const flow = await flowById(item.cible_id);
  const present = await observed(flow);
  if (item.type === 'appliquer_regle') {
    if (!present) throw new Error('VERIFICATION_FAILED:flow_missing');
    return;
  }
  if (present) throw new Error('VERIFICATION_FAILED:flow_present');
  if (item.type === 'defaire_regle') {
    await sequelize.query(
      "UPDATE regles_flux SET etat='brouillon', statut_sync='a_appliquer', modifie_le=NOW(3) WHERE id=:id",
      { replacements: { id: flow.id } },
    );
    return;
  }
  await sequelize.query(
    "UPDATE regles_flux SET etat='supprime', statut_sync='applique', modifie_le=NOW(3) WHERE id=:id",
    { replacements: { id: flow.id } },
  );
}
/** RG4 : une règle non appliquée redevient brouillon ; une règle supprimée est réinstallée. */
export async function compensateFlowOperation(item: FlowOperation): Promise<boolean> {
  const flow = await flowById(item.cible_id).catch(() => null);
  if (!flow) return true;
  if (item.type === 'appliquer_regle') {
    await controllerClient
      .request(`/switches/${await dpidOf(flow.switch_id)}/flows/${cookieForRule(flow.id)}`, {
        method: 'DELETE',
      })
      .catch(ignore404);
    await sequelize.query(
      "UPDATE regles_flux SET etat='brouillon', statut_sync='a_appliquer', modifie_le=NOW(3) WHERE id=:id",
      { replacements: { id: flow.id } },
    );
    return true;
  }
  await applyFlow(flow); // supprimer_regle / defaire_regle : la règle est réinstallée
  return true;
}
export function normalizeRule(rule: RuleSpec): RuleSpec {
  const criteria = { ...rule.criteres };
  if (
    (criteria.ipv4_src ||
      criteria.ipv4_dst ||
      criteria.ip_proto !== undefined ||
      criteria.tcp_src ||
      criteria.tcp_dst ||
      criteria.udp_src ||
      criteria.udp_dst) &&
    criteria.eth_type === undefined
  )
    criteria.eth_type = 0x0800;
  if (
    (criteria.tcp_src !== undefined || criteria.tcp_dst !== undefined) &&
    criteria.ip_proto === undefined
  )
    criteria.ip_proto = 6;
  if (
    (criteria.udp_src !== undefined || criteria.udp_dst !== undefined) &&
    criteria.ip_proto === undefined
  )
    criteria.ip_proto = 17;
  return { ...rule, criteres: criteria };
}
export type { RuleSpec };
