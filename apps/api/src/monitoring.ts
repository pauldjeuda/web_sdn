import { Redis } from 'ioredis';
import { QueryTypes } from 'sequelize';
import { config } from './config.js';
import { sequelize } from './db.js';
import { controllerClient, infraClient } from './integrations.js';
import { publishSdnEvent } from './events.js';
import { portRate, type PortSample, type PortSnapshot } from './port-rates.js';
import {
  listAlerts,
  openAlert,
  resolveAlert,
  resolveAlertsNotIn,
  type AlertCode,
  type AlertView,
} from './alerts.js';

export type MetricSample = {
  collected_at: string;
  machines_actives: number;
  switches_connectes: number;
  regles_actives: number;
  debit_total_bps: number;
};
type PortStat = {
  port_no: number;
  rx_bytes: number;
  tx_bytes: number;
  rx_errors?: number;
  tx_errors?: number;
  rx_dropped?: number;
  tx_dropped?: number;
};
type SwitchStatus = { dpid: string; connected: boolean };
type LinkStatus = { src?: { dpid?: string }; dst?: { dpid?: string }; state?: string };
type InfraStatus = { vms: Array<{ id?: string; name?: string; state: string }> };
type WantedVm = { id: string; nom: string; etat: string };
type Counter = { bytes: number; rx: number; tx: number; at: number };

const redis = new Redis(config.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 2 });
const historyKey = 'sdn:metrics:history:v1';
const portsKey = 'sdn:metrics:ports:v1';
let lastSignature = '';
export const METRICS_RETENTION_HOURS = 24;
const historyRetentionMs = METRICS_RETENTION_HOURS * 60 * 60 * 1000;
const previousCounters = new Map<string, Counter>();

async function ensureRedis(): Promise<void> {
  if (redis.status === 'wait') await redis.connect();
}

export async function collectMetrics(): Promise<MetricSample | null> {
  await ensureRedis();
  const [infraResult, switchesResult, linksResult, rules, wantedVms] = await Promise.all([
    infraClient.request<InfraStatus>('/inspect').then(
      (value) => ({ ok: true as const, value }),
      () => ({ ok: false as const }),
    ),
    controllerClient.request<SwitchStatus[]>('/switches').then(
      (value) => ({ ok: true as const, value }),
      () => ({ ok: false as const }),
    ),
    controllerClient.request<LinkStatus[]>('/links').then(
      (value) => ({ ok: true as const, value }),
      () => ({ ok: false as const }),
    ),
    sequelize.query<{ total: number }>(
      "SELECT COUNT(*) AS total FROM regles_flux WHERE etat='applique'",
      { type: QueryTypes.SELECT },
    ),
    sequelize.query<WantedVm>(
      "SELECT id,nom,etat FROM machines WHERE supprime_le IS NULL AND etat='demarree'",
      { type: QueryTypes.SELECT },
    ),
  ]);
  // Cahier §5.5 / CU2 : adaptateur injoignable → alerte persistante ; aucune mesure inventée.
  const controllerUp = switchesResult.ok && linksResult.ok;
  const agentUp = infraResult.ok;
  if (controllerUp) await resolveAlert('controller-unreachable');
  else
    await openAlert({
      cle: 'controller-unreachable',
      code: 'CONTROLLER_UNREACHABLE',
      gravite: 'critique',
      cibleType: 'controleur',
      cibleId: 'controleur',
      message: 'Le contrôleur SDN est injoignable.',
    });
  if (agentUp) await resolveAlert('agent-unreachable');
  else
    await openAlert({
      cle: 'agent-unreachable',
      code: 'AGENT_UNREACHABLE',
      gravite: 'critique',
      cibleType: 'hote',
      cibleId: 'agent',
      message: 'L’agent d’infrastructure est injoignable.',
    });
  await sequelize.query(
    "UPDATE hotes SET etat=:etat, derniere_vue=IF('en_ligne'=:etat, NOW(3), derniere_vue) WHERE supprime_le IS NULL",
    { replacements: { etat: agentUp ? 'en_ligne' : 'hors_ligne' } },
  );
  if (!controllerUp || !agentUp || !infraResult.ok || !switchesResult.ok || !linksResult.ok)
    return null;
  const infra = infraResult.value;
  const switches = switchesResult.value;
  const links = linksResult.value;
  const now = Date.now();
  let byteRate = 0;
  const observedCounters = new Set<string>();
  const statsResults = await Promise.allSettled(
    switches
      .filter((item) => item.connected)
      .map(async (item) => ({
        dpid: item.dpid,
        ports: await controllerClient.request<PortStat[]>(
          `/switches/${encodeURIComponent(item.dpid)}/stats/ports`,
        ),
      })),
  );
  const portSnapshots: PortSnapshot[] = [];
  for (const result of statsResults) {
    if (result.status !== 'fulfilled') continue;
    for (const port of result.value.ports) {
      const key = `${result.value.dpid}:${port.port_no}`;
      const rx = Number(port.rx_bytes);
      const tx = Number(port.tx_bytes);
      const bytes = rx + tx;
      if (!Number.isFinite(bytes) || bytes < 0) continue;
      observedCounters.add(key);
      const previous = previousCounters.get(key);
      if (previous && bytes >= previous.bytes && now > previous.at)
        byteRate += ((bytes - previous.bytes) * 8_000) / (now - previous.at);
      const rate = portRate(
        previous && { rx_bytes: previous.rx, tx_bytes: previous.tx, at: previous.at },
        { rx_bytes: rx, tx_bytes: tx, at: now },
      );
      portSnapshots.push({
        dpid: result.value.dpid,
        port_no: port.port_no,
        rx_bps: rate?.rx_bps ?? 0,
        tx_bps: rate?.tx_bps ?? 0,
        rx_bytes: rx,
        tx_bytes: tx,
        rx_errors: Number(port.rx_errors ?? 0),
        tx_errors: Number(port.tx_errors ?? 0),
        rx_dropped: Number(port.rx_dropped ?? 0),
        tx_dropped: Number(port.tx_dropped ?? 0),
      });
      previousCounters.set(key, { bytes, rx, tx, at: now });
    }
  }
  for (const key of previousCounters.keys())
    if (!observedCounters.has(key)) previousCounters.delete(key);

  const sample: MetricSample = {
    collected_at: new Date(now).toISOString(),
    machines_actives: infra.vms.filter((vm) => vm.state === 'running').length,
    switches_connectes: switches.filter((item) => item.connected).length,
    regles_actives: Number(rules[0]?.total ?? 0),
    debit_total_bps: Math.max(0, Math.round(byteRate)),
  };
  const encoded = JSON.stringify(sample);
  await redis
    .multi()
    .zadd(historyKey, now, encoded)
    .zremrangebyscore(historyKey, '-inf', now - historyRetentionMs)
    .expire(historyKey, (METRICS_RETENTION_HOURS + 1) * 60 * 60)
    .zadd(
      portsKey,
      now,
      JSON.stringify({
        collected_at: sample.collected_at,
        ports: portSnapshots,
      } satisfies PortSample),
    )
    .zremrangebyscore(portsKey, '-inf', now - historyRetentionMs)
    .expire(portsKey, (METRICS_RETENTION_HOURS + 1) * 60 * 60)
    .exec();
  // Topologie en direct : tout changement observé (switchs, liens, machines, ports) est poussé aux clients connectés.
  const signature = JSON.stringify([
    switches.map((item) => [item.dpid, item.connected]).sort(),
    links.map((item) => [item.src?.dpid, item.dst?.dpid, item.state]).sort(),
    infra.vms.map((vm) => [vm.id ?? vm.name, vm.state]).sort(),
    [...observedCounters].sort(),
  ]);
  if (signature !== lastSignature) {
    lastSignature = signature;
    await publishSdnEvent({
      type: 'topology.changed',
      minimum_role: 'observateur',
      data: { version: now, change: 'observe' },
    });
  }
  await publishSdnEvent({ type: 'metrics.updated', minimum_role: 'observateur', data: sample });
  await reconcileAlerts(switches, links, infra, wantedVms);
  return sample;
}

const MONITORING_CODES: readonly AlertCode[] = ['SWITCH_DISCONNECTED', 'LINK_DOWN', 'VM_CRASHED'];

async function reconcileAlerts(
  switches: SwitchStatus[],
  links: LinkStatus[],
  infra: InfraStatus,
  wantedVms: WantedVm[],
): Promise<void> {
  const active = new Set<string>();
  for (const item of switches)
    if (!item.connected) {
      const cle = `switch-disconnected:${item.dpid}`;
      active.add(cle);
      await openAlert({
        cle,
        code: 'SWITCH_DISCONNECTED',
        gravite: 'critique',
        cibleType: 'switch',
        cibleId: item.dpid,
        message: `Le switch ${item.dpid} ne répond plus.`,
      });
    }
  for (const item of links)
    if (item.state === 'down') {
      const endpoints = [item.src?.dpid ?? 'inconnu', item.dst?.dpid ?? 'inconnu'].sort();
      const cle = `link-down:${endpoints.join(':')}`;
      active.add(cle);
      await openAlert({
        cle,
        code: 'LINK_DOWN',
        gravite: 'avertissement',
        cibleType: 'lien',
        cibleId: cle,
        message: `Le lien ${endpoints[0]} ↔ ${endpoints[1]} est coupé.`,
      });
    }
  for (const item of wantedVms) {
    const observed = infra.vms.find((vm) => vm.id === item.id || vm.name === item.nom);
    if (observed?.state === 'running') continue;
    const cle = `vm-crashed:${item.id}`;
    active.add(cle);
    await openAlert({
      cle,
      code: 'VM_CRASHED',
      gravite: 'avertissement',
      cibleType: 'machine',
      cibleId: item.id,
      message: `La machine ${item.nom} est arrêtée alors qu’elle est voulue démarrée.`,
    });
  }
  await resolveAlertsNotIn(MONITORING_CODES, active);
}

export async function readMetricHistory(minutes: number): Promise<MetricSample[]> {
  await ensureRedis();
  const minimum = Date.now() - minutes * 60 * 1000;
  const values = await redis.zrangebyscore(historyKey, minimum, '+inf');
  return values.map((item) => JSON.parse(item) as MetricSample);
}

export async function readPortSamples(minutes: number): Promise<PortSample[]> {
  await ensureRedis();
  const values = await redis.zrangebyscore(portsKey, Date.now() - minutes * 60 * 1000, '+inf');
  return values.map((item) => JSON.parse(item) as PortSample);
}
export async function readLatestPorts(): Promise<PortSample | null> {
  await ensureRedis();
  const [value] = await redis.zrevrange(portsKey, 0, 0);
  return value ? (JSON.parse(value) as PortSample) : null;
}

export async function readActiveAlerts(): Promise<AlertView[]> {
  return listAlerts('ouverte');
}

export function startMetricsCollector(
  intervalMs = config.METRICS_INTERVAL_SEC * 1000,
): () => Promise<void> {
  let stopped = false;
  let running = false;
  const collect = async (): Promise<void> => {
    if (stopped || running) return;
    running = true;
    try {
      await collectMetrics();
    } catch (error) {
      process.stderr.write(
        `Collecte des métriques impossible : ${error instanceof Error ? error.message : 'erreur inconnue'}\n`,
      );
    } finally {
      running = false;
    }
  };
  void collect();
  const timer = setInterval(() => {
    void collect();
  }, intervalMs);
  timer.unref();
  return async () => {
    stopped = true;
    clearInterval(timer);
    if (redis.status === 'ready') await redis.quit();
    else redis.disconnect();
  };
}
