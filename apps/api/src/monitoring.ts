import { Redis } from 'ioredis';
import { QueryTypes } from 'sequelize';
import { config } from './config.js';
import { sequelize } from './db.js';
import { controllerClient, infraClient } from './integrations.js';
import { publishSdnEvent } from './events.js';

export type MetricSample = {
  collected_at: string;
  machines_actives: number;
  switches_connectes: number;
  regles_actives: number;
  debit_total_bps: number;
};
export type ActiveAlert = {
  id: string;
  code: string;
  gravite: 'avertissement' | 'critique';
  cible_id: string;
  message: string;
  ouverte_le: string;
};
type PortStat = { port_no: number; rx_bytes: number; tx_bytes: number };
type SwitchStatus = { dpid: string; connected: boolean };
type LinkStatus = { src?: { dpid?: string }; dst?: { dpid?: string }; state?: string };
type InfraStatus = { vms: Array<{ id?: string; name?: string; state: string }> };
type WantedVm = { id: string; nom: string; etat: string };
type Counter = { bytes: number; at: number };

const redis = new Redis(config.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 2 });
const historyKey = 'sdn:metrics:history:v1';
const alertsKey = 'sdn:alerts:active:v1';
const historyRetentionMs = 60 * 60 * 1000;
const alertFreshnessSeconds = 120;
const previousCounters = new Map<string, Counter>();

async function ensureRedis(): Promise<void> { if (redis.status === 'wait') await redis.connect(); }

export async function collectMetrics(): Promise<MetricSample> {
  await ensureRedis();
  const [infra, switches, links, rules, wantedVms] = await Promise.all([
    infraClient.request<InfraStatus>('/inspect'),
    controllerClient.request<SwitchStatus[]>('/switches'),
    controllerClient.request<LinkStatus[]>('/links'),
    sequelize.query<{ total: number }>("SELECT COUNT(*) AS total FROM regles_flux WHERE etat='applique'", { type: QueryTypes.SELECT }),
    sequelize.query<WantedVm>("SELECT id,nom,etat FROM machines WHERE supprime_le IS NULL AND etat='demarree'", { type: QueryTypes.SELECT }),
  ]);
  const now = Date.now();
  let byteRate = 0;
  const observedCounters = new Set<string>();
  const statsResults = await Promise.allSettled(switches.filter((item) => item.connected).map(async (item) => ({
    dpid: item.dpid,
    ports: await controllerClient.request<PortStat[]>(`/switches/${encodeURIComponent(item.dpid)}/stats/ports`),
  })));
  for (const result of statsResults) {
    if (result.status !== 'fulfilled') continue;
    for (const port of result.value.ports) {
      const key = `${result.value.dpid}:${port.port_no}`;
      const bytes = Number(port.rx_bytes) + Number(port.tx_bytes);
      if (!Number.isFinite(bytes) || bytes < 0) continue;
      observedCounters.add(key);
      const previous = previousCounters.get(key);
      if (previous && bytes >= previous.bytes && now > previous.at) byteRate += ((bytes - previous.bytes) * 8_000) / (now - previous.at);
      previousCounters.set(key, { bytes, at: now });
    }
  }
  for (const key of previousCounters.keys()) if (!observedCounters.has(key)) previousCounters.delete(key);

  const sample: MetricSample = {
    collected_at: new Date(now).toISOString(),
    machines_actives: infra.vms.filter((vm) => vm.state === 'running').length,
    switches_connectes: switches.filter((item) => item.connected).length,
    regles_actives: Number(rules[0]?.total ?? 0),
    debit_total_bps: Math.max(0, Math.round(byteRate)),
  };
  const encoded = JSON.stringify(sample);
  await redis.multi()
    .zadd(historyKey, now, encoded)
    .zremrangebyscore(historyKey, '-inf', now - historyRetentionMs)
    .expire(historyKey, 2 * 60 * 60)
    .exec();
  await publishSdnEvent({ type: 'metrics.updated', minimum_role: 'observateur', data: sample });
  await reconcileAlerts(switches, links, infra, wantedVms);
  return sample;
}

function isMonitoringAlert(id: string): boolean { return id.startsWith('switch-disconnected:') || id.startsWith('link-down:') || id.startsWith('vm-crashed:'); }

async function reconcileAlerts(switches: SwitchStatus[], links: LinkStatus[], infra: InfraStatus, wantedVms: WantedVm[]): Promise<void> {
  const now = new Date().toISOString();
  const current = new Map<string, ActiveAlert>();
  for (const item of switches) if (!item.connected) {
    const id = `switch-disconnected:${item.dpid}`;
    current.set(id, { id, code: 'SWITCH_DISCONNECTED', gravite: 'critique', cible_id: item.dpid, message: `Le switch ${item.dpid} ne répond plus.`, ouverte_le: now });
  }
  for (const item of links) if (item.state === 'down') {
    const endpoints = [item.src?.dpid ?? 'inconnu', item.dst?.dpid ?? 'inconnu'].sort();
    const id = `link-down:${endpoints.join(':')}`;
    current.set(id, { id, code: 'LINK_DOWN', gravite: 'avertissement', cible_id: id, message: `Le lien ${endpoints[0]} ↔ ${endpoints[1]} est indisponible.`, ouverte_le: now });
  }
  for (const item of wantedVms) {
    const observed = infra.vms.find((vm) => vm.id === item.id || vm.name === item.nom);
    if (observed?.state === 'running') continue;
    const id = `vm-crashed:${item.id}`;
    current.set(id, { id, code: 'VM_CRASHED', gravite: 'avertissement', cible_id: item.id, message: `La machine ${item.nom} est arrêtée alors qu’elle est voulue démarrée.`, ouverte_le: now });
  }
  const existingRaw = await redis.hgetall(alertsKey);
  const existing = new Map(Object.entries(existingRaw).map(([id, value]) => [id, JSON.parse(value) as ActiveAlert]));
  const transaction = redis.multi();
  const removed = [...existing.keys()].filter((id) => isMonitoringAlert(id) && !current.has(id));
  if (removed.length) transaction.hdel(alertsKey, ...removed);
  for (const [id, alert] of current) {
    if (existing.has(id)) alert.ouverte_le = existing.get(id)?.ouverte_le ?? now;
    transaction.hset(alertsKey, id, JSON.stringify(alert));
  }
  transaction.expire(alertsKey, alertFreshnessSeconds);
  await transaction.exec();
  for (const [id, alert] of current) if (!existing.has(id)) await publishSdnEvent({ type: 'alert.raised', minimum_role: 'observateur', data: alert });
  for (const [id, alert] of existing) if (isMonitoringAlert(id) && !current.has(id)) await publishSdnEvent({ type: 'alert.cleared', minimum_role: 'observateur', data: { ...alert, resolue_le: now } });
}

export async function openOrRefreshAlert(alert: ActiveAlert): Promise<void> {
  await ensureRedis();
  const previous = await redis.hget(alertsKey, alert.id);
  if (previous) alert.ouverte_le = (JSON.parse(previous) as ActiveAlert).ouverte_le;
  await redis.multi().hset(alertsKey, alert.id, JSON.stringify(alert)).expire(alertsKey, alertFreshnessSeconds).exec();
  if (!previous) await publishSdnEvent({ type: 'alert.raised', minimum_role: 'observateur', data: alert });
}

export async function resolveAlert(id: string): Promise<void> {
  await ensureRedis();
  const previous = await redis.hget(alertsKey, id);
  if (!previous) return;
  await redis.hdel(alertsKey, id);
  const alert = JSON.parse(previous) as ActiveAlert;
  await publishSdnEvent({ type: 'alert.cleared', minimum_role: 'observateur', data: { ...alert, resolue_le: new Date().toISOString() } });
}

export async function readMetricHistory(minutes: number): Promise<MetricSample[]> {
  await ensureRedis();
  const minimum = Date.now() - minutes * 60 * 1000;
  const values = await redis.zrangebyscore(historyKey, minimum, '+inf');
  return values.map((item) => JSON.parse(item) as MetricSample);
}

export async function readActiveAlerts(): Promise<ActiveAlert[]> {
  await ensureRedis();
  const values = await redis.hgetall(alertsKey);
  return Object.values(values).map((item) => JSON.parse(item) as ActiveAlert).sort((a, b) => a.ouverte_le.localeCompare(b.ouverte_le));
}

export function startMetricsCollector(intervalMs = config.METRICS_INTERVAL_SEC * 1000): () => Promise<void> {
  let stopped = false;
  let running = false;
  const collect = async (): Promise<void> => {
    if (stopped || running) return;
    running = true;
    try { await collectMetrics(); }
    catch (error) { process.stderr.write(`Collecte des métriques impossible : ${error instanceof Error ? error.message : 'erreur inconnue'}\n`); }
    finally { running = false; }
  };
  void collect();
  const timer = setInterval(() => { void collect(); }, intervalMs);
  timer.unref();
  return async () => {
    stopped = true;
    clearInterval(timer);
    if (redis.status === 'ready') await redis.quit();
    else redis.disconnect();
  };
}

