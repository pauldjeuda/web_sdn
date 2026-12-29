import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { QueryTypes } from 'sequelize';
import { isManagedCookie, cookieForRule } from '@sdn/netmodel';
import { config } from './config.js';
import { sequelize } from './db.js';
import { controllerClient, infraClient } from './integrations.js';
import { openAlert, resolveAlert } from './alerts.js';
import { publishSdnEvent } from './events.js';

export type DriftKind = 'MANQUANT' | 'DIVERGENT' | 'SUPPLEMENTAIRE' | 'NON_GERE';
export type DriftItem = {
  type: 'switch' | 'machine' | 'link' | 'flow';
  kind: DriftKind;
  id: string;
  cible_id: string;
  details: string;
  corrigeable: boolean;
};
export type ReconciliationReport = {
  id: string;
  host_id: string;
  debut: string;
  fin: string;
  ecarts: DriftItem[];
  total: number;
};
type DbSwitch = {
  id: string;
  hote_id: string;
  nom: string;
  dpid: string;
  etat: string;
  statut_sync: string;
};
type DbMachine = {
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
  statut_sync: string;
  switch_nom: string | null;
};
type DbLink = {
  id: string;
  type: string;
  extremite_a_id: string;
  extremite_b_id: string;
  etat: string;
  statut_sync: string;
};
type DbFlow = {
  id: number;
  switch_id: string;
  nom: string;
  priorite: number;
  table_id: number;
  criteres: unknown;
  actions: unknown;
  statut_sync: string;
};
type ObservedSwitch = { dpid: string; connected: boolean };
type ObservedBridge = { name: string; dpid: string };
type ObservedVm = {
  id: string;
  name: string;
  state: string;
  mac: string;
  bridge: string | null;
  vcpu: number;
  memoire_mo: number;
};
type ObservedFlow = {
  cookie: string;
  priority: number;
  table_id: number;
  match: unknown;
  actions: unknown;
};
type ObservedLink = { src?: { dpid?: string }; dst?: { dpid?: string }; state?: string };
const redis = new Redis(config.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 2 });
const reportTtlSeconds = 24 * 60 * 60;
const HISTORY_SIZE = 50;
export type ReportSummary = {
  id: string;
  debut: string;
  fin: string;
  total: number;
  par_type: Record<string, number>;
  non_geres: number;
};
function countBy(items: DriftItem[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items)
    if (item.kind !== 'NON_GERE') counts[item.type] = (counts[item.type] ?? 0) + 1;
  return counts;
}
const activeStatuses = [
  'en_attente',
  'validation',
  'application',
  'verification',
  'retour_arriere',
];

async function ensureRedis(): Promise<void> {
  if (redis.status === 'wait') await redis.connect();
}
async function rows<T extends object>(
  sql: string,
  replacements: Record<string, unknown> = {},
): Promise<T[]> {
  return sequelize.query<T>(sql, { replacements, type: QueryTypes.SELECT });
}
function objectValue<T>(value: T | string): T {
  return typeof value === 'string' ? (JSON.parse(value) as T) : value;
}
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
      .join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}
function drift(
  type: DriftItem['type'],
  kind: DriftKind,
  id: string,
  details: string,
  corrigeable = false,
): DriftItem {
  return { type, kind, id, cible_id: id, details, corrigeable };
}

export async function runReconciliation(): Promise<ReconciliationReport> {
  await ensureRedis();
  const debut = new Date().toISOString();
  const [
    hosts,
    desiredSwitches,
    desiredMachines,
    desiredLinks,
    desiredFlows,
    activeOps,
    inspect,
    observedSwitches,
    observedLinks,
  ] = await Promise.all([
    rows<{ id: string }>('SELECT id FROM hotes WHERE supprime_le IS NULL ORDER BY nom LIMIT 1'),
    rows<DbSwitch>(
      'SELECT id,hote_id,nom,dpid,etat,statut_sync FROM switches WHERE supprime_le IS NULL',
    ),
    rows<DbMachine>(
      'SELECT m.id,m.hote_id,m.switch_id,m.nom,m.etat,m.vcpu,m.memoire_mo,m.disque_go,m.image,m.adresse_mac,m.adresse_ip,m.port_ovs,m.statut_sync,s.nom AS switch_nom FROM machines m LEFT JOIN switches s ON s.id=m.switch_id WHERE m.supprime_le IS NULL',
    ),
    rows<DbLink>(
      'SELECT id,type,extremite_a_id,extremite_b_id,etat,statut_sync FROM liens WHERE supprime_le IS NULL',
    ),
    rows<DbFlow>(
      "SELECT id,switch_id,nom,priorite,table_id,criteres,actions,statut_sync FROM regles_flux WHERE etat='applique'",
    ),
    rows<{ type: string; cible_type: string; cible_id: string }>(
      `SELECT type,cible_type,cible_id FROM operations WHERE statut IN (:statuses)`,
      { statuses: activeStatuses },
    ),
    infraClient.request<{ bridges: ObservedBridge[]; vms: ObservedVm[] }>('/inspect'),
    controllerClient.request<ObservedSwitch[]>('/switches'),
    controllerClient.request<ObservedLink[]>('/links'),
  ]);
  const hostId = hosts[0]?.id ?? 'unknown';
  const report: ReconciliationReport = {
    id: randomUUID(),
    host_id: hostId,
    debut,
    fin: new Date().toISOString(),
    ecarts: [],
    total: 0,
  };
  const activeTargets = new Set(activeOps.map((item) => `${item.cible_type}:${item.cible_id}`));
  const skipAllFlows = activeOps.some(
    (item) =>
      item.type === 'appliquer_modele' || item.type === 'retirer_modele' || item.type === 'annuler',
  );
  const switchedById = new Map(desiredSwitches.map((item) => [item.id, item]));
  const observedBridgeByDpid = new Map(
    inspect.bridges.map((item) => [item.dpid.toLowerCase(), item]),
  );
  const observedSwitchByDpid = new Map(
    observedSwitches.map((item) => [item.dpid.toLowerCase(), item]),
  );
  const flowsBySwitch = new Map<string, ObservedFlow[]>();
  await Promise.all(
    desiredSwitches
      .filter((item) => observedSwitchByDpid.get(item.dpid.toLowerCase())?.connected)
      .map(async (item) => {
        flowsBySwitch.set(
          item.id,
          await controllerClient.request<ObservedFlow[]>(
            `/switches/${encodeURIComponent(item.dpid)}/flows`,
          ),
        );
      }),
  );

  const add = (item: DriftItem): void => {
    report.ecarts.push(item);
  };
  for (const item of desiredSwitches) {
    if (activeTargets.has(`switches:${item.id}`)) continue;
    const bridge = observedBridgeByDpid.get(item.dpid.toLowerCase());
    const connection = observedSwitchByDpid.get(item.dpid.toLowerCase());
    if (!bridge)
      add(
        drift(
          'switch',
          'MANQUANT',
          item.id,
          `Le pont ${item.nom} (${item.dpid}) est absent.`,
          true,
        ),
      );
    else if (!connection?.connected)
      add(
        drift(
          'switch',
          'DIVERGENT',
          item.id,
          `Le switch ${item.nom} est présent mais non connecté au contrôleur.`,
          false,
        ),
      );
    await sequelize.query('UPDATE switches SET statut_sync=:status WHERE id=:id', {
      replacements: { id: item.id, status: bridge && connection?.connected ? 'applique' : 'ecart' },
    });
  }

  for (const item of desiredMachines) {
    if (activeTargets.has(`machines:${item.id}`)) continue;
    const observed = inspect.vms.find(
      (candidate) => candidate.id === item.id || candidate.name === item.nom,
    );
    let status: 'applique' | 'ecart' = 'applique';
    if (!observed) {
      add(
        drift(
          'machine',
          'MANQUANT',
          item.id,
          `La machine ${item.nom} est absente de l’hôte.`,
          true,
        ),
      );
      status = 'ecart';
    } else {
      const expectedState =
        item.etat === 'demarree' ? 'running' : item.etat === 'arretee' ? 'shutoff' : undefined;
      const switchName = item.switch_nom ?? switchedById.get(item.switch_id ?? '')?.nom ?? null;
      const mismatch =
        observed.id !== item.id ||
        observed.mac.toLowerCase() !== item.adresse_mac.toLowerCase() ||
        observed.bridge !== switchName ||
        observed.vcpu !== item.vcpu ||
        observed.memoire_mo !== item.memoire_mo ||
        (expectedState !== undefined && observed.state !== expectedState);
      if (mismatch) {
        add(
          drift(
            'machine',
            'DIVERGENT',
            item.id,
            `Les paramètres observés de ${item.nom} diffèrent de l’état voulu.`,
            true,
          ),
        );
        status = 'ecart';
      }
    }
    await sequelize.query('UPDATE machines SET statut_sync=:status WHERE id=:id', {
      replacements: { id: item.id, status },
    });
  }

  for (const item of desiredLinks.filter((link) => link.type === 'switch_switch')) {
    if (activeTargets.has(`liens:${item.id}`)) continue;
    const a = switchedById.get(item.extremite_a_id);
    const b = switchedById.get(item.extremite_b_id);
    if (!a || !b) {
      add(drift('link', 'DIVERGENT', item.id, 'Une extrémité du lien voulu est introuvable.'));
      continue;
    }
    const observed = observedLinks.find((candidate) => {
      const left = candidate.src?.dpid?.toLowerCase();
      const right = candidate.dst?.dpid?.toLowerCase();
      return (
        (left === a.dpid.toLowerCase() && right === b.dpid.toLowerCase()) ||
        (left === b.dpid.toLowerCase() && right === a.dpid.toLowerCase())
      );
    });
    const status =
      observed && (item.etat === 'actif' ? observed.state === 'up' : observed.state === 'down')
        ? 'applique'
        : 'ecart';
    if (!observed)
      add(
        drift('link', 'MANQUANT', item.id, `Le lien entre ${a.nom} et ${b.nom} est absent.`, true),
      );
    else if (status === 'ecart')
      add(
        drift(
          'link',
          'DIVERGENT',
          item.id,
          `Le lien entre ${a.nom} et ${b.nom} est en panne.`,
          false,
        ),
      );
    await sequelize.query('UPDATE liens SET statut_sync=:status WHERE id=:id', {
      replacements: { id: item.id, status },
    });
  }

  const desiredFlowCookies = new Set<string>();
  if (!skipAllFlows) {
    for (const item of desiredFlows) {
      const sw = switchedById.get(item.switch_id);
      const cookie = cookieForRule(item.id);
      desiredFlowCookies.add(`${item.switch_id}:${cookie.toLowerCase()}`);
      if (activeTargets.has(`regles_flux:${item.id}`)) continue;
      const observed = (flowsBySwitch.get(item.switch_id) ?? []).find(
        (candidate) => candidate.cookie.toLowerCase() === cookie.toLowerCase(),
      );
      let status: 'applique' | 'ecart' = 'applique';
      if (!sw || !observed) {
        add(
          drift(
            'flow',
            'MANQUANT',
            String(item.id),
            `La règle ${item.nom} n’est pas présente sur son switch.`,
            true,
          ),
        );
        status = 'ecart';
      } else if (
        observed.priority !== item.priorite ||
        observed.table_id !== item.table_id ||
        stable(observed.match) !== stable(objectValue(item.criteres)) ||
        stable(observed.actions) !== stable(objectValue(item.actions))
      ) {
        add(
          drift(
            'flow',
            'DIVERGENT',
            String(item.id),
            `La règle ${item.nom} diffère de l’état voulu.`,
            true,
          ),
        );
        status = 'ecart';
      }
      await sequelize.query('UPDATE regles_flux SET statut_sync=:status WHERE id=:id', {
        replacements: { id: item.id, status },
      });
    }
    for (const sw of desiredSwitches)
      for (const observed of flowsBySwitch.get(sw.id) ?? []) {
        const cookie = observed.cookie.toLowerCase();
        if (observed.priority === 0 && cookie === cookieForRule(0).toLowerCase()) continue;
        if (isManagedCookie(cookie) && !desiredFlowCookies.has(`${sw.id}:${cookie}`))
          add(
            drift(
              'flow',
              'SUPPLEMENTAIRE',
              cookie,
              `Un flux géré sans règle voulue est présent sur ${sw.nom}.`,
              true,
            ),
          );
        else if (!isManagedCookie(cookie))
          add(
            drift(
              'flow',
              'NON_GERE',
              cookie,
              `Flux non géré observé sur ${sw.nom}; il ne sera jamais modifié.`,
            ),
          );
      }
  }

  // Éléments présents sur l'hôte mais inconnus de la plateforme : signalés, jamais modifiés ni supprimés.
  const knownDpids = new Set(desiredSwitches.map((item) => item.dpid.toLowerCase()));
  for (const bridge of inspect.bridges)
    if (!knownDpids.has(bridge.dpid.toLowerCase()))
      add(
        drift(
          'switch',
          'NON_GERE',
          bridge.name,
          `Pont non géré observé : ${bridge.name} (${bridge.dpid}) ; il ne sera jamais modifié.`,
        ),
      );
  const knownVms = new Set(desiredMachines.flatMap((item) => [item.id, item.nom]));
  for (const vm of inspect.vms)
    if (!knownVms.has(vm.id) && !knownVms.has(vm.name))
      add(
        drift(
          'machine',
          'NON_GERE',
          vm.name,
          `Machine non gérée observée : ${vm.name} ; elle ne sera jamais modifiée.`,
        ),
      );
  report.ecarts.sort(
    (a, b) =>
      a.type.localeCompare(b.type) || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id),
  );
  report.total = report.ecarts.filter((item) => item.kind !== 'NON_GERE').length;
  report.fin = new Date().toISOString();
  await redis.set(`recon:last:${hostId}`, JSON.stringify(report), 'EX', reportTtlSeconds);
  await redis
    .multi()
    .lpush(
      `recon:history:${hostId}`,
      JSON.stringify({
        id: report.id,
        debut: report.debut,
        fin: report.fin,
        total: report.total,
        par_type: countBy(report.ecarts),
        non_geres: report.ecarts.filter((item) => item.kind === 'NON_GERE').length,
      }),
    )
    .ltrim(`recon:history:${hostId}`, 0, HISTORY_SIZE - 1)
    .expire(`recon:history:${hostId}`, reportTtlSeconds * 7)
    .exec();
  if (report.total) {
    await openAlert({
      cle: `drift-detected:${hostId}`,
      code: 'DRIFT_DETECTED',
      gravite: 'avertissement',
      cibleType: 'hote',
      cibleId: hostId,
      message: `${report.total} écart(s) entre l’état voulu et l’état observé.`,
    });
  } else await resolveAlert(`drift-detected:${hostId}`);
  await publishSdnEvent({
    type: 'reconciliation.updated',
    minimum_role: 'observateur',
    data: {
      host_id: hostId,
      ecarts: report.total,
      derniere_execution: report.fin,
      report_id: report.id,
    },
  });
  return report;
}

export async function readLastReport(): Promise<ReconciliationReport | null> {
  await ensureRedis();
  const hosts = await rows<{ id: string }>(
    'SELECT id FROM hotes WHERE supprime_le IS NULL ORDER BY nom LIMIT 1',
  );
  const raw = await redis.get(`recon:last:${hosts[0]?.id ?? 'unknown'}`);
  return raw ? (JSON.parse(raw) as ReconciliationReport) : null;
}

/** Historique des comparaisons (50 dernières), du plus récent au plus ancien. */
export async function readHistory(limit = 20): Promise<ReportSummary[]> {
  await ensureRedis();
  const hosts = await rows<{ id: string }>(
    'SELECT id FROM hotes WHERE supprime_le IS NULL ORDER BY nom LIMIT 1',
  );
  return (
    await redis.lrange(
      `recon:history:${hosts[0]?.id ?? 'unknown'}`,
      0,
      Math.min(limit, HISTORY_SIZE) - 1,
    )
  ).map((item) => JSON.parse(item) as ReportSummary);
}

export async function readReport(id: string): Promise<ReconciliationReport | null> {
  await ensureRedis();
  const report = await readLastReport();
  return report?.id === id ? report : null;
}
