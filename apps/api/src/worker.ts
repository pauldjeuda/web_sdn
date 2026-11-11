import { randomUUID } from 'node:crypto';
import { Worker, type Job } from 'bullmq';
import { QueryTypes } from 'sequelize';
import { cookieForRule } from '@sdn/netmodel';
import { appendAudit } from './audit.js';
import { config } from './config.js';
import { sequelize } from './db.js';
import { controllerClient, infraClient, simulatorClient } from './integrations.js';
import { operationsQueue, queueConnection, type OperationJob } from './jobs.js';
import { closeEventPublisher, publishSdnEvent } from './events.js';
import { readReport, runReconciliation, type DriftItem } from './reconciliation.js';

type OperationRow = {
  id: string; type: string; cible_type: string; cible_id: string; parametres: Record<string, unknown> | string;
  etat_precedent: Record<string, unknown> | string | null; etapes: Array<Record<string, unknown>> | string;
  statut: string; auteur_id: string; auteur_email?: string; operation_parente_id: string | null;
};
type MachineRow = { id: string; hote_id: string; switch_id: string | null; nom: string; etat: string; vcpu: number; memoire_mo: number; disque_go: number; image: string; adresse_mac: string; adresse_ip: string | null; port_ovs: string | null; dpid: string | null; switch_nom: string | null };
type FlowRow = { id: number; switch_id: string; nom: string; priorite: number; table_id: number; criteres: Record<string, unknown> | string; actions: Array<Record<string, unknown>> | string; etat: string; statut_sync: string };
type SimInspect = { vms: Array<{ id: string; name: string; state: string; bridge: string | null; mac: string; vcpu: number; memoire_mo: number }> };
const lockStore = await import('ioredis').then(({ Redis }) => new Redis(config.REDIS_URL, { maxRetriesPerRequest: 2 }));
const activeOperationStatuses = ['en_attente', 'validation', 'application', 'verification', 'retour_arriere'];

function jsonObject<T>(value: T | string | null): T | null {
  if (value === null) return null;
  return typeof value === 'string' ? JSON.parse(value) as T : value;
}
async function rows<T extends object>(sql: string, replacements: Record<string, unknown>): Promise<T[]> {
  return sequelize.query<T>(sql, { replacements, type: QueryTypes.SELECT });
}
async function operation(id: string): Promise<OperationRow> {
  const found = await rows<OperationRow>('SELECT * FROM operations WHERE id=:id LIMIT 1', { id });
  if (!found[0]) throw new Error('OPERATION_NOT_FOUND');
  const item = found[0];
  item.parametres = jsonObject(item.parametres) ?? {};
  item.etat_precedent = jsonObject(item.etat_precedent);
  item.etapes = jsonObject(item.etapes) ?? [];
  return item;
}
async function saveOperation(item: OperationRow, status: string, step?: Record<string, unknown>, error?: string): Promise<void> {
  const steps = (jsonObject(item.etapes) as Array<Record<string, unknown>> | null) ?? [];
  if (step) steps.push(step);
  const terminal = ['appliquee', 'refusee', 'annulee', 'echec'].includes(status);
  await sequelize.query(
    `UPDATE operations SET statut=:status, etapes=:steps, erreur=:error, modifie_le=NOW(3),
       fin=IF(:terminal, NOW(3), fin), duree_ms=IF(:terminal, TIMESTAMPDIFF(MICROSECOND,debut,NOW(3))/1000, duree_ms)
     WHERE id=:id`,
    { replacements: { id: item.id, status, steps: JSON.stringify(steps), error: error ? JSON.stringify({ detail: error }) : null, terminal } },
  );
  await appendAudit({ authorId: item.auteur_id, authorEmail: item.auteur_email ?? 'systeme@sdn.local', action: 'operation.statut_change', targetType: item.cible_type, targetId: item.cible_id, operationId: item.id, before: { statut: item.statut }, after: { statut: status, ...(step ? { etape: step } : {}) }, result: status === 'echec' ? 'echec' : 'succes' });
  await publishSdnEvent({ type: 'operation.updated', minimum_role: 'operateur', data: { id: item.id, type: item.type, statut: status, cible: { type: item.cible_type, id: item.cible_id }, ...(step ? { etape: step } : {}), ...(error ? { erreur: error } : {}) } });
  if (status === 'appliquee') await publishSdnEvent({ type: 'topology.changed', minimum_role: 'observateur', data: { version: Date.now(), changes: [{ type: item.cible_type, id: item.cible_id, op: item.type }] } });
  item.statut = status;
  item.etapes = steps;
}
async function machineById(id: string): Promise<MachineRow> {
  const found = await rows<MachineRow>(
    `SELECT m.*, s.dpid, s.nom AS switch_nom FROM machines m LEFT JOIN switches s ON s.id=m.switch_id WHERE m.id=:id AND m.supprime_le IS NULL LIMIT 1`, { id },
  );
  if (!found[0]) throw new Error('MACHINE_NOT_FOUND');
  return found[0];
}
async function inspect(): Promise<SimInspect> { return infraClient.request<SimInspect>('/inspect'); }
async function waitForVm(id: string, expected: 'running' | 'shutoff' | 'absent'): Promise<void> {
  for (let attempt = 0; attempt < 18; attempt += 1) {
    const current = await inspect();
    const vm = current.vms.find((candidate) => candidate.id === id);
    if ((expected === 'absent' && !vm) || (expected !== 'absent' && vm?.state === expected)) return;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`VERIFICATION_FAILED:${expected}`);
}
async function putMachine(machine: MachineRow): Promise<void> {
  if (!machine.switch_nom) throw new Error('SWITCH_REQUIRED');
  await infraClient.request(`/vms/${encodeURIComponent(machine.nom)}`, { method: 'PUT', body: JSON.stringify({ id: machine.id, bridge: machine.switch_nom, mac: machine.adresse_mac, ip: machine.adresse_ip, vcpu: machine.vcpu, memoire_mo: machine.memoire_mo, disque_go: machine.disque_go, image: machine.image, port_name: machine.port_ovs ?? `v-${machine.nom}` }) });
}

async function applyFlow(flow: FlowRow): Promise<void> {
  const rule = { id: String(flow.id), switch_id: flow.switch_id, nom: flow.nom, priorite: flow.priorite, table_id: flow.table_id, criteres: jsonObject(flow.criteres) ?? {}, actions: jsonObject(flow.actions) ?? [] };
  const [switchRow] = await rows<{ dpid: string }>('SELECT dpid FROM switches WHERE id=:id', { id: flow.switch_id });
  if (!switchRow) throw new Error('SWITCH_NOT_FOUND');
  await controllerClient.request(`/switches/${switchRow.dpid}/flows/${cookieForRule(flow.id)}`, { method: 'PUT', body: JSON.stringify({ table_id: flow.table_id, priority: flow.priorite, match: rule.criteres, actions: rule.actions }) });
  const observed = await controllerClient.request<Array<{ cookie: string }>>(`/switches/${switchRow.dpid}/flows`);
  if (!observed.some((candidate) => candidate.cookie.toLowerCase() === cookieForRule(flow.id).toLowerCase())) throw new Error('VERIFICATION_FAILED:flow_missing');
  await sequelize.query("UPDATE regles_flux SET etat='applique', statut_sync='applique', modifie_le=NOW(3) WHERE id=:id", { replacements: { id: flow.id } });
}

async function processMachine(item: OperationRow, params: Record<string, unknown>): Promise<void> {
  const machine = await machineById(item.cible_id);
  if (item.type === 'creer_machine') {
    await putMachine(machine);
    const shouldStart = params.demarrer !== false;
    if (shouldStart) {
      await infraClient.request(`/vms/${encodeURIComponent(machine.nom)}/start`, { method: 'POST', body: '{}' });
      await waitForVm(machine.id, 'running');
    }
    await sequelize.query('UPDATE machines SET etat=:state, statut_sync=\'applique\', modifie_le=NOW(3) WHERE id=:id', { replacements: { id: machine.id, state: shouldStart ? 'demarree' : 'arretee' } });
    return;
  }
  if (item.type === 'demarrer_machine' || item.type === 'arreter_machine') {
    const starting = item.type === 'demarrer_machine';
    await infraClient.request(`/vms/${encodeURIComponent(machine.nom)}/${starting ? 'start' : 'stop'}`, { method: 'POST', body: '{}' });
    await waitForVm(machine.id, starting ? 'running' : 'shutoff');
    await sequelize.query('UPDATE machines SET etat=:state, statut_sync=\'applique\', modifie_le=NOW(3) WHERE id=:id', { replacements: { id: machine.id, state: starting ? 'demarree' : 'arretee' } });
    return;
  }
  throw new Error(`UNSUPPORTED_OPERATION:${item.type}`);
}

async function processPolicy(item: OperationRow, params: Record<string, unknown>): Promise<void> {
  const flows = await rows<FlowRow>("SELECT * FROM regles_flux WHERE instance_politique_id=:instance AND etat<>'supprime' ORDER BY id", { instance: String(params.instance_id) });
  const applied: FlowRow[] = [];
  try {
    for (const flow of flows) { applied.push(flow); await applyFlow(flow); }
    const machineIds = Array.isArray(params.machine_ids) ? params.machine_ids.map(String) : [];
    const allMachines = await rows<{ id: string }>('SELECT id FROM machines WHERE supprime_le IS NULL', {});
    for (const selected of machineIds) for (const other of allMachines.map((machine) => machine.id)) {
      if (selected === other) continue;
      const [forward, reverse] = await Promise.all([
        simulatorClient.request<{ allowed: boolean }>(`/sim/probe?src=${encodeURIComponent(selected)}&dst=${encodeURIComponent(other)}`),
        simulatorClient.request<{ allowed: boolean }>(`/sim/probe?src=${encodeURIComponent(other)}&dst=${encodeURIComponent(selected)}`),
      ]);
      if (params.mode === 'totale' && (forward.allowed || reverse.allowed)) throw new Error('VERIFICATION_FAILED:isolation_probe_allowed');
      if (params.mode === 'groupe' && machineIds.includes(other) && (!forward.allowed || !reverse.allowed)) throw new Error('VERIFICATION_FAILED:group_probe_blocked');
    }
  } catch (error) {
    try {
      for (const flow of applied.reverse()) {
        const [sw] = await rows<{ dpid: string }>('SELECT dpid FROM switches WHERE id=:id', { id: flow.switch_id });
        if (sw) await controllerClient.request(`/switches/${sw.dpid}/flows/${cookieForRule(flow.id)}`, { method: 'DELETE' });
        await sequelize.query("UPDATE regles_flux SET etat='supprime', statut_sync='applique', modifie_le=NOW(3) WHERE id=:id", { replacements: { id: flow.id } });
      }
      throw new Error(`OPERATION_COMPENSATED:${error instanceof Error ? error.message : 'APPLICATION_FAILED'}`);
    } catch (compensationError) {
      if (compensationError instanceof Error && compensationError.message.startsWith('OPERATION_COMPENSATED:')) throw compensationError;
      throw new Error(`ROLLBACK_FAILED:${compensationError instanceof Error ? compensationError.message : 'UNKNOWN'}`);
    }
  }
}

async function processRollback(item: OperationRow, params: Record<string, unknown>): Promise<void> {
  const original = await operation(String(params.operation_id));
  const originalParams = jsonObject(original.parametres) ?? {};
  if (original.type === 'appliquer_modele') {
    const flows = await rows<FlowRow>("SELECT * FROM regles_flux WHERE instance_politique_id=:instance AND etat<>'supprime' ORDER BY id DESC", { instance: String(originalParams.instance_id) });
    for (const flow of flows) {
      const [sw] = await rows<{ dpid: string }>('SELECT dpid FROM switches WHERE id=:id', { id: flow.switch_id });
      if (sw) await controllerClient.request(`/switches/${sw.dpid}/flows/${cookieForRule(flow.id)}`, { method: 'DELETE' });
      await sequelize.query("UPDATE regles_flux SET etat='supprime', statut_sync='applique', modifie_le=NOW(3) WHERE id=:id", { replacements: { id: flow.id } });
    }
    await sequelize.query('UPDATE operations SET annulee_par_id=:rollback WHERE id=:original', { replacements: { rollback: item.id, original: original.id } });
    return;
  }
  throw new Error('OPERATION_NOT_ROLLBACKABLE');
}

async function repairDrift(item: DriftItem): Promise<void> {
  if (!item.corrigeable) return;
  if (item.type === 'machine') {
    const machine = await machineById(item.id);
    const observed = (await inspect()).vms.find((vm) => vm.id === machine.id || vm.name === machine.nom);
    await putMachine(machine);
    const target = machine.etat === 'demarree' ? 'running' : 'shutoff';
    if (!observed || observed.state !== target) {
      await infraClient.request(`/vms/${encodeURIComponent(machine.nom)}/${target === 'running' ? 'start' : 'stop'}`, { method: 'POST', body: '{}' });
      await waitForVm(machine.id, target);
    }
    await sequelize.query("UPDATE machines SET statut_sync='applique', modifie_le=NOW(3) WHERE id=:id", { replacements: { id: machine.id } });
    return;
  }
  if (item.type === 'flow' && item.kind !== 'SUPPLEMENTAIRE') {
    const [flow] = await rows<FlowRow>('SELECT * FROM regles_flux WHERE id=:id AND etat=\'applique\' LIMIT 1', { id: item.id });
    if (!flow) throw new Error(`FLOW_NOT_FOUND:${item.id}`);
    await applyFlow(flow);
    return;
  }
  if (item.type === 'flow' && item.kind === 'SUPPLEMENTAIRE') {
    const switches = await rows<{ dpid: string }>('SELECT dpid FROM switches WHERE supprime_le IS NULL', {});
    for (const sw of switches) {
      const flows = await controllerClient.request<Array<{ cookie: string }>>(`/switches/${encodeURIComponent(sw.dpid)}/flows`).catch(() => []);
      if (flows.some((flow) => flow.cookie.toLowerCase() === item.id.toLowerCase())) {
        await controllerClient.request(`/switches/${encodeURIComponent(sw.dpid)}/flows/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
        return;
      }
    }
  }
}

async function processReconciliation(params: Record<string, unknown>): Promise<void> {
  if (typeof params.report_id !== 'string') throw new Error('RECONCILIATION_REPORT_REQUIRED');
  const report = await readReport(params.report_id);
  if (!report) throw new Error('RECONCILIATION_REPORT_EXPIRED');
  const onlyFlows = params.only_flows === true;
  const actionable = report.ecarts.filter((item) => item.corrigeable && item.kind !== 'NON_GERE' && (!onlyFlows || (item.type === 'flow' && item.kind !== 'SUPPLEMENTAIRE')));
  for (const drift of actionable) await repairDrift(drift);
  const after = await runReconciliation();
  const remaining = onlyFlows ? after.ecarts.filter((item) => item.type === 'flow' && item.kind !== 'NON_GERE' && item.kind !== 'SUPPLEMENTAIRE').length : after.total;
  if (remaining) throw new Error(`RECONCILIATION_INCOMPLETE:${remaining}`);
}

async function runOperation(job: Job<OperationJob>): Promise<void> {
  const item = await operation(job.data.operationId);
  const params = jsonObject(item.parametres) ?? {};
  const key = `sdn:target:${item.cible_type}:${item.cible_id}`;
  const lockToken = randomUUID();
  const acquired = await lockStore.set(key, lockToken, 'EX', 60, 'NX');
  if (acquired !== 'OK') throw new Error('TARGET_BUSY');
  const began = Date.now();
  try {
    await saveOperation(item, 'validation', { nom: 'validation', statut: 'ok', duree_ms: Date.now() - began });
    if (item.type === 'creer_machine' || item.type === 'demarrer_machine' || item.type === 'arreter_machine') {
      await saveOperation(item, 'application', { nom: 'application', statut: 'en_cours' });
      try {
        await processMachine(item, params);
      } catch (error) {
        if (item.type === 'creer_machine') {
          try {
            const machine = await machineById(item.cible_id);
            await infraClient.request(`/vms/${encodeURIComponent(machine.nom)}`, { method: 'DELETE' });
            await sequelize.query("UPDATE machines SET supprime_le=NOW(3), statut_sync='erreur', modifie_le=NOW(3) WHERE id=:id", { replacements: { id: machine.id } });
            await saveOperation(item, 'retour_arriere', { nom: 'compensation', statut: 'ok' });
            await saveOperation(item, 'annulee', { nom: 'verification', statut: 'echec' }, error instanceof Error ? error.message : 'Erreur réseau.');
            return;
          } catch { /* preserve the original operation failure below */ }
        }
        throw error;
      }
    } else if (item.type === 'appliquer_modele') {
      await saveOperation(item, 'application', { nom: 'application', statut: 'en_cours' });
      try { await processPolicy(item, params); }
      catch (error) {
        if (error instanceof Error && error.message.startsWith('OPERATION_COMPENSATED:')) {
          const detail = error.message.replace('OPERATION_COMPENSATED:', '');
          await saveOperation(item, 'retour_arriere', { nom: 'compensation', statut: 'ok' });
          await saveOperation(item, 'annulee', { nom: 'verification', statut: 'echec' }, detail);
          return;
        }
        throw error;
      }
    } else if (item.type === 'annuler') {
      await saveOperation(item, 'application', { nom: 'application', statut: 'en_cours' });
      await processRollback(item, params);
    } else if (item.type === 'reconcilier') {
      await saveOperation(item, 'application', { nom: 'correction', statut: 'en_cours' });
      await processReconciliation(params);
    } else {
      throw new Error(`UNSUPPORTED_OPERATION:${item.type}`);
    }
    await saveOperation(item, 'verification', { nom: 'verification', statut: 'ok', duree_ms: Date.now() - began });
    await saveOperation(item, 'appliquee', { nom: 'terminee', statut: 'ok', duree_ms: Date.now() - began });
  } catch (error) {
    await saveOperation(item, 'echec', { nom: 'echec', statut: 'echec' }, error instanceof Error ? error.message : 'Erreur réseau.');
  } finally {
    const current = await lockStore.get(key);
    if (current === lockToken) await lockStore.del(key);
  }
}

const worker = new Worker<OperationJob>('sdn-operations', runOperation, { connection: queueConnection, concurrency: 4, lockDuration: 60_000 });
worker.on('ready', () => process.stdout.write('Worker SDN prêt ; file des opérations active.\n'));
worker.on('failed', (job, error) => process.stderr.write(`operation=${job?.data.operationId ?? 'unknown'} worker_error=${error.name}\n`));

let reconciliationBusy = false;
async function enqueueSystemReconciliation(reportId: string, hostId: string, params: Record<string, unknown>): Promise<void> {
  const [author] = await rows<{ id: string; email: string }>("SELECT id,email FROM utilisateurs WHERE role='administrateur' AND etat='actif' ORDER BY cree_le LIMIT 1", {});
  if (!author) return;
  const target = await rows<{ id: string }>("SELECT id FROM operations WHERE cible_type='hotes' AND cible_id=:host AND statut IN (:statuses) AND type='reconcilier' LIMIT 1", { host: hostId, statuses: activeOperationStatuses });
  if (target.length) return;
  const idempotencyKey = `system-reconcile:${reportId}:${params.only_flows === true ? 'flows' : 'all'}`;
  const duplicate = await rows<{ id: string }>('SELECT id FROM operations WHERE auteur_id=:author AND cle_idempotence=:key LIMIT 1', { author: author.id, key: idempotencyKey });
  if (duplicate.length) return;
  const id = randomUUID();
  const jobParams = { ...params, report_id: reportId };
  await sequelize.query(
    `INSERT INTO operations (id,type,cible_type,cible_id,parametres,etat_precedent,etapes,statut,erreur,auteur_id,operation_parente_id,cle_idempotence,debut)
     VALUES (:id,'reconcilier','hotes',:host,:params,NULL,JSON_ARRAY(),'en_attente',NULL,:author,NULL,:key,NOW(3))`,
    { replacements: { id, host: hostId, params: JSON.stringify(jobParams), author: author.id, key: idempotencyKey } },
  );
  await appendAudit({ authorId: author.id, authorEmail: author.email, action: 'operation.created', targetType: 'hotes', targetId: hostId, operationId: id, after: { type: 'reconcilier', statut: 'en_attente', systeme: true } });
  await publishSdnEvent({ type: 'operation.updated', minimum_role: 'operateur', data: { id, type: 'reconcilier', statut: 'en_attente', cible: { type: 'hotes', id: hostId } } });
  try { await operationsQueue.add('execute', { operationId: id }, { jobId: id, attempts: 1, removeOnComplete: 1000, removeOnFail: 1000 }); }
  catch (error) {
    await sequelize.query("UPDATE operations SET statut='echec', erreur=:error, fin=NOW(3) WHERE id=:id", { replacements: { id, error: JSON.stringify({ detail: error instanceof Error ? error.message : 'File indisponible.' }) } });
    throw error;
  }
}

async function reconcileOnSchedule(): Promise<void> {
  if (reconciliationBusy) return;
  reconciliationBusy = true;
  try {
    const report = await runReconciliation();
    const drifts = report.ecarts.filter((item) => item.kind !== 'NON_GERE');
    if (config.AUTO_CORRECT_DRIFT === 'true' && drifts.length > 0 && drifts.every((item) => item.corrigeable)) {
      await enqueueSystemReconciliation(report.id, report.host_id, {});
    }
  } catch (error) { process.stderr.write(`reconciliation_error=${error instanceof Error ? error.message : 'unknown'}\n`); }
  finally { reconciliationBusy = false; }
}

async function watchControllerRestart(): Promise<void> {
  try {
    const health = await controllerClient.request<{ started_at?: string }>('/health');
    if (!health.started_at) return;
    const key = 'sdn:controller:started-at:v1';
    const previous = await lockStore.get(key);
    if (!previous) { await lockStore.set(key, health.started_at); return; }
    if (previous === health.started_at) return;
    await lockStore.set(key, health.started_at);
    const report = await runReconciliation();
    const missingFlows = report.ecarts.filter((item) => item.type === 'flow' && ['MANQUANT', 'DIVERGENT'].includes(item.kind));
    if (config.AUTO_RESYNC_ON_RECONNECT === 'true' && missingFlows.length) await enqueueSystemReconciliation(report.id, report.host_id, { only_flows: true, cause: 'controller_restarted' });
  } catch { /* Temporary controller outages are handled by the next health poll. */ }
}
const reconcileTimer = setInterval(() => { void reconcileOnSchedule(); }, config.RECONCILE_INTERVAL_SEC * 1000);
reconcileTimer.unref();
const controllerWatchTimer = setInterval(() => { void watchControllerRestart(); }, 5_000);
controllerWatchTimer.unref();
void reconcileOnSchedule();
void watchControllerRestart();

async function shutdown(): Promise<void> { clearInterval(reconcileTimer); clearInterval(controllerWatchTimer); await worker.close(); await operationsQueue.close(); await lockStore.quit(); await closeEventPublisher(); await sequelize.close(); }
process.once('SIGTERM', () => { void shutdown(); });
process.once('SIGINT', () => { void shutdown(); });
