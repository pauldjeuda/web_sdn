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
import { acquireLocks, lockKey, TargetBusyError, type LockHandle } from './locks.js';
import {
  ACTIVE_STATUSES,
  assertTransition,
  TERMINAL_STATUSES,
  type OperationStatus,
} from './operation-states.js';

type OperationRow = {
  id: string;
  type: string;
  cible_type: string;
  cible_id: string;
  parametres: Record<string, unknown> | string;
  etat_precedent: Record<string, unknown> | string | null;
  etapes: Array<Record<string, unknown>> | string;
  statut: string;
  auteur_id: string;
  auteur_email?: string;
  operation_parente_id: string | null;
};
import { inverseOf, type Virtual } from './rollback-inverse.js';
import { isRollbackable, loadOp, markRolledBack, type OpRow } from './rollback.js';
import {
  deleteMeters,
  metersOf,
  putMeters,
  removeInstanceOnController,
  restoreInstanceOnController,
  verifyInstanceRemoved,
} from './policies-ops.js';
import {
  applyFlowOperation,
  compensateFlowOperation,
  isFlowType,
  lockTargetsFlow,
  validateFlow,
  verifyFlowOperation,
} from './flows-ops.js';
import {
  applyTopology,
  compensateTopology,
  isTopologyType,
  linkById,
  lockTargetsTopology,
  putBridge,
  putLink,
  switchById,
  validateTopology,
  verifyTopology,
} from './topology-ops.js';
import {
  RefusedError,
  jsonObject,
  rows,
  machineById,
  inspect,
  waitForVm,
  putMachine,
  applyFlow,
  deleteFlowSafe,
  type FlowRow,
  type MachineRow,
} from './infra-helpers.js';
const lockStore = await import('ioredis').then(
  ({ Redis }) => new Redis(config.REDIS_URL, { maxRetriesPerRequest: 2 }),
);
const activeOperationStatuses: readonly string[] = ACTIVE_STATUSES;

async function operation(id: string): Promise<OperationRow> {
  const found = await rows<OperationRow>('SELECT * FROM operations WHERE id=:id LIMIT 1', { id });
  if (!found[0]) throw new Error('OPERATION_NOT_FOUND');
  const item = found[0];
  item.parametres = jsonObject(item.parametres) ?? {};
  item.etat_precedent = jsonObject(item.etat_precedent);
  item.etapes = jsonObject(item.etapes) ?? [];
  return item;
}
async function saveOperation(
  item: OperationRow,
  status: OperationStatus,
  step?: Record<string, unknown>,
  error?: string,
): Promise<void> {
  assertTransition(item.statut as OperationStatus, status);
  const steps = (jsonObject(item.etapes) as Array<Record<string, unknown>> | null) ?? [];
  if (step) steps.push(step);
  const terminal = (TERMINAL_STATUSES as readonly string[]).includes(status);
  await sequelize.query(
    `UPDATE operations SET statut=:status, etapes=:steps, erreur=:error, modifie_le=NOW(3),
       fin=IF(:terminal, NOW(3), fin), duree_ms=IF(:terminal, TIMESTAMPDIFF(MICROSECOND,debut,NOW(3))/1000, duree_ms)
     WHERE id=:id`,
    {
      replacements: {
        id: item.id,
        status,
        steps: JSON.stringify(steps),
        error: error ? JSON.stringify({ detail: error }) : null,
        terminal,
      },
    },
  );
  await appendAudit({
    authorId: item.auteur_id,
    authorEmail: item.auteur_email ?? 'systeme@sdn.local',
    action: 'operation.statut_change',
    targetType: item.cible_type,
    targetId: item.cible_id,
    operationId: item.id,
    before: { statut: item.statut },
    after: { statut: status, ...(step ? { etape: step } : {}) },
    result: status === 'echec' ? 'echec' : 'succes',
  });
  await publishSdnEvent({
    type: 'operation.updated',
    minimum_role: 'operateur',
    data: {
      id: item.id,
      type: item.type,
      statut: status,
      cible: { type: item.cible_type, id: item.cible_id },
      ...(step ? { etape: step } : {}),
      ...(error ? { erreur: error } : {}),
    },
  });
  if (status === 'appliquee')
    await publishSdnEvent({
      type: 'topology.changed',
      minimum_role: 'observateur',
      data: {
        version: Date.now(),
        changes: [{ type: item.cible_type, id: item.cible_id, op: item.type }],
      },
    });
  item.statut = status;
  item.etapes = steps;
}

async function applyMachine(item: OperationRow, params: Record<string, unknown>): Promise<void> {
  const machine = await machineById(item.cible_id);
  if (item.type === 'creer_machine') {
    await putMachine(machine);
    if (params.demarrer !== false)
      await infraClient.request(`/vms/${encodeURIComponent(machine.nom)}/start`, {
        method: 'POST',
        body: '{}',
      });
    return;
  }
  const starting = item.type === 'demarrer_machine';
  await infraClient.request(
    `/vms/${encodeURIComponent(machine.nom)}/${starting ? 'start' : 'stop'}`,
    { method: 'POST', body: '{}' },
  );
}
/** RG3 : l'état réel est relu avant de déclarer l'opération appliquée. */
async function verifyMachine(item: OperationRow, params: Record<string, unknown>): Promise<void> {
  const machine = await machineById(item.cible_id);
  const running =
    item.type === 'creer_machine' ? params.demarrer !== false : item.type === 'demarrer_machine';
  await waitForVm(machine.id, running ? 'running' : 'shutoff');
  await sequelize.query(
    "UPDATE machines SET etat=:state, statut_sync='applique', modifie_le=NOW(3) WHERE id=:id",
    { replacements: { id: machine.id, state: running ? 'demarree' : 'arretee' } },
  );
}
/** RG4 : rétablit l'état précédent. Renvoie false si aucun retour arrière n'est possible pour ce type. */
async function compensateMachine(item: OperationRow): Promise<boolean> {
  const machine = await machineById(item.cible_id).catch(() => null);
  if (!machine) return true;
  if (item.type === 'creer_machine') {
    await infraClient
      .request(`/vms/${encodeURIComponent(machine.nom)}`, { method: 'DELETE' })
      .catch((error: unknown) => {
        if (!(error instanceof Error && error.message === 'ADAPTER_404')) throw error;
      });
    await sequelize.query(
      "UPDATE machines SET supprime_le=NOW(3), statut_sync='erreur', modifie_le=NOW(3) WHERE id=:id",
      { replacements: { id: machine.id } },
    );
    return true;
  }
  const target = machine.etat === 'demarree' ? 'running' : 'shutoff';
  const observed = (await inspect()).vms.find(
    (vm) => vm.id === machine.id || vm.name === machine.nom,
  );
  if (observed?.state !== target) {
    await infraClient.request(
      `/vms/${encodeURIComponent(machine.nom)}/${target === 'running' ? 'start' : 'stop'}`,
      { method: 'POST', body: '{}' },
    );
    await waitForVm(machine.id, target);
  }
  return true;
}

async function policyFlows(params: Record<string, unknown>): Promise<FlowRow[]> {
  return rows<FlowRow>(
    "SELECT * FROM regles_flux WHERE instance_politique_id=:instance AND etat<>'supprime' ORDER BY id",
    { instance: String(params.instance_id) },
  );
}
async function applyPolicy(params: Record<string, unknown>): Promise<void> {
  await putMeters(metersOf(params));
  for (const flow of await policyFlows(params)) await applyFlow(flow);
}
async function verifyPolicy(params: Record<string, unknown>): Promise<void> {
  const machineIds = Array.isArray(params.machine_ids) ? params.machine_ids.map(String) : [];
  if (params.code !== 'isolation') return; // pare-feu et débit : la présence des flux est vérifiée à l'application
  // Mode réel : aucune sonde de trafic n'existe encore ; la présence de chaque flux est déjà vérifiée à l'application (applyFlow).
  if (config.INFRA_MODE !== 'simulated') return;
  const allMachines = await rows<{ id: string }>(
    'SELECT id FROM machines WHERE supprime_le IS NULL',
    {},
  );
  for (const selected of machineIds)
    for (const other of allMachines.map((machine) => machine.id)) {
      if (selected === other) continue;
      const [forward, reverse] = await Promise.all([
        simulatorClient.request<{ allowed: boolean }>(
          `/sim/probe?src=${encodeURIComponent(selected)}&dst=${encodeURIComponent(other)}`,
        ),
        simulatorClient.request<{ allowed: boolean }>(
          `/sim/probe?src=${encodeURIComponent(other)}&dst=${encodeURIComponent(selected)}`,
        ),
      ]);
      if (params.mode === 'totale' && (forward.allowed || reverse.allowed))
        throw new Error('VERIFICATION_FAILED:isolation_probe_allowed');
      if (
        params.mode === 'groupe' &&
        machineIds.includes(other) &&
        (!forward.allowed || !reverse.allowed)
      )
        throw new Error('VERIFICATION_FAILED:group_probe_blocked');
    }
}
async function compensatePolicy(params: Record<string, unknown>): Promise<boolean> {
  for (const flow of (await policyFlows(params)).reverse()) await deleteFlowSafe(flow);
  await deleteMeters(metersOf(params));
  return true;
}

/** Retour arrière (CU7) : chaque étape (dépendantes d'abord) est validée, appliquée puis vérifiée comme une opération ordinaire. */
const stepIds = (params: Record<string, unknown>): string[] =>
  Array.isArray(params.steps) ? params.steps.map(String) : [String(params.operation_id)];
const asRow = (virtual: Virtual, original: OpRow, item: OperationRow): OperationRow => ({
  id: original.id,
  type: virtual.type,
  cible_type: virtual.cible_type,
  cible_id: virtual.cible_id,
  parametres: virtual.parametres,
  etat_precedent: null,
  etapes: [],
  statut: 'application',
  auteur_id: item.auteur_id,
  operation_parente_id: item.id,
});
async function validateRollback(params: Record<string, unknown>): Promise<void> {
  for (const id of stepIds(params)) {
    const original = await loadOp(id);
    if (!original) throw new RefusedError('OPERATION_NOT_FOUND');
    if (!isRollbackable(original.type)) throw new RefusedError('OPERATION_NOT_ROLLBACKABLE');
    if (original.statut !== 'appliquee') throw new RefusedError('OPERATION_NOT_APPLIED');
    if (original.annulee_par_id) throw new RefusedError('ALREADY_ROLLED_BACK');
  }
}
async function rollbackLockKeys(
  item: OperationRow,
  params: Record<string, unknown>,
): Promise<string[]> {
  const keys = new Set<string>();
  for (const id of stepIds(params)) {
    const original = await loadOp(id);
    if (!original) continue;
    const { virtual } = await inverseOf(original).catch(() => ({ virtual: undefined }));
    if (virtual)
      for (const key of await lockKeysFor(asRow(virtual, original, item), virtual.parametres))
        keys.add(key);
  }
  return [...keys];
}
async function processRollback(item: OperationRow, params: Record<string, unknown>): Promise<void> {
  for (const id of stepIds(params)) {
    const original = await loadOp(id);
    if (!original || original.statut !== 'appliquee' || original.annulee_par_id)
      throw new Error(`ROLLBACK_FAILED:${id}:operation_modifiee`);
    const { virtual, prepare } = await inverseOf(original);
    const row = asRow(virtual, original, item);
    let undo: (() => Promise<void>) | undefined;
    try {
      undo = await prepare?.();
      await validate(row, virtual.parametres);
    } catch (error) {
      await undo?.();
      throw new Error(`ROLLBACK_FAILED:${original.type}:${message(error)}`);
    }
    try {
      await apply(row, virtual.parametres);
      await verify(row, virtual.parametres);
    } catch (error) {
      await compensate(row, virtual.parametres).catch(() => undefined);
      await undo?.();
      throw new Error(`ROLLBACK_FAILED:${original.type}:${message(error)}`);
    }
    await markRolledBack(original.id, item.id);
    await appendAudit({
      authorId: item.auteur_id,
      authorEmail: item.auteur_email ?? 'systeme@sdn.local',
      action: 'operation.annulee',
      targetType: original.cible_type,
      targetId: original.cible_id,
      operationId: item.id,
      before: { operation: original.id, type: original.type },
      after: { statut: 'annulee' },
    });
  }
}

/** Ordre de réparation : les ponts avant les liens, les liens avant les machines, les règles en dernier (elles dépendent des ponts). */
const REPAIR_ORDER: Record<DriftItem['type'], number> = { switch: 0, link: 1, machine: 2, flow: 3 };
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
async function repairDrift(item: DriftItem): Promise<void> {
  if (!item.corrigeable) return;
  if (item.type === 'switch') {
    await putBridge(await switchById(item.id));
    await sleep(300);
    return;
  }
  if (item.type === 'link') {
    await putLink(await linkById(item.id));
    return;
  }
  if (item.type === 'machine') {
    const machine = await machineById(item.id);
    const observed = (await inspect()).vms.find(
      (vm) => vm.id === machine.id || vm.name === machine.nom,
    );
    await putMachine(machine);
    const target = machine.etat === 'demarree' ? 'running' : 'shutoff';
    if (!observed || observed.state !== target) {
      await infraClient.request(
        `/vms/${encodeURIComponent(machine.nom)}/${target === 'running' ? 'start' : 'stop'}`,
        { method: 'POST', body: '{}' },
      );
      await waitForVm(machine.id, target);
    }
    await sequelize.query(
      "UPDATE machines SET statut_sync='applique', modifie_le=NOW(3) WHERE id=:id",
      { replacements: { id: machine.id } },
    );
    return;
  }
  if (item.type === 'flow' && item.kind !== 'SUPPLEMENTAIRE') {
    const [flow] = await rows<FlowRow>(
      "SELECT * FROM regles_flux WHERE id=:id AND etat='applique' LIMIT 1",
      { id: item.id },
    );
    if (!flow) throw new Error(`FLOW_NOT_FOUND:${item.id}`);
    await applyFlow(flow);
    return;
  }
  if (item.type === 'flow' && item.kind === 'SUPPLEMENTAIRE') {
    const switches = await rows<{ dpid: string }>(
      'SELECT dpid FROM switches WHERE supprime_le IS NULL',
      {},
    );
    for (const sw of switches) {
      const flows = await controllerClient
        .request<Array<{ cookie: string }>>(`/switches/${encodeURIComponent(sw.dpid)}/flows`)
        .catch(() => []);
      if (flows.some((flow) => flow.cookie.toLowerCase() === item.id.toLowerCase())) {
        await controllerClient.request(
          `/switches/${encodeURIComponent(sw.dpid)}/flows/${encodeURIComponent(item.id)}`,
          { method: 'DELETE' },
        );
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
  const targets = Array.isArray(params.cibles)
    ? new Set(
        (params.cibles as Array<{ type: string; id: string }>).map(
          (item) => `${item.type}:${item.id}`,
        ),
      )
    : null;
  const wanted = (item: DriftItem): boolean =>
    item.corrigeable &&
    item.kind !== 'NON_GERE' &&
    (!onlyFlows || (item.type === 'flow' && item.kind !== 'SUPPLEMENTAIRE')) &&
    (!targets || targets.has(`${item.type}:${item.id}`));
  // Plusieurs passes : recréer un pont efface ses règles, qui ne sont détectées qu'à la comparaison suivante.
  let current = report;
  for (let pass = 0; pass < 3; pass += 1) {
    const actionable = current.ecarts
      .filter(wanted)
      .sort((a, b) => REPAIR_ORDER[a.type] - REPAIR_ORDER[b.type]);
    if (!actionable.length) break;
    for (const drift of actionable) await repairDrift(drift);
    current = await runReconciliation();
    if (targets) break;
  }
  const remainingItems = current.ecarts.filter(
    (item) =>
      item.kind !== 'NON_GERE' &&
      (!onlyFlows || (item.type === 'flow' && item.kind !== 'SUPPLEMENTAIRE')) &&
      (!targets || targets.has(`${item.type}:${item.id}`)),
  );
  if (remainingItems.length)
    throw new Error(
      `RECONCILIATION_INCOMPLETE:${remainingItems.length}:${remainingItems
        .slice(0, 3)
        .map((item) => `${item.type}/${item.kind}`)
        .join(',')}`,
    );
}

async function lockKeysFor(item: OperationRow, params: Record<string, unknown>): Promise<string[]> {
  if (isTopologyType(item.type))
    return (await lockTargetsTopology(item)).map(([type, id]) => lockKey(type, id));
  if (isFlowType(item.type))
    return (await lockTargetsFlow(item)).map(([type, id]) => lockKey(type, id));
  if (item.type === 'appliquer_modele' || item.type === 'retirer_modele')
    return (Array.isArray(params.machine_ids) ? params.machine_ids.map(String) : []).map((id) =>
      lockKey('machines', id),
    );
  if (item.type === 'reconcilier') return [lockKey('hotes', item.cible_id)];
  if (item.type === 'annuler') return rollbackLockKeys(item, params);
  return [lockKey(item.cible_type, item.cible_id)];
}
/** Validation (RG3, avant application) : toute cause de refus lève RefusedError. */
async function validate(item: OperationRow, params: Record<string, unknown>): Promise<void> {
  if (isTopologyType(item.type)) return validateTopology(item);
  if (isFlowType(item.type)) return validateFlow(item);
  if (['creer_machine', 'demarrer_machine', 'arreter_machine'].includes(item.type)) {
    if (!(await machineById(item.cible_id).catch(() => null)))
      throw new RefusedError('MACHINE_NOT_FOUND');
  } else if (item.type === 'appliquer_modele' || item.type === 'retirer_modele') {
    if (!(await policyFlows(params)).length) throw new RefusedError('POLICY_EMPTY');
  } else if (item.type === 'annuler') {
    await validateRollback(params);
  } else if (item.type === 'reconcilier') {
    if (typeof params.report_id !== 'string' || !(await readReport(params.report_id)))
      throw new RefusedError('RECONCILIATION_REPORT_EXPIRED');
  } else throw new RefusedError(`UNSUPPORTED_OPERATION:${item.type}`);
}
async function apply(item: OperationRow, params: Record<string, unknown>): Promise<void> {
  if (isTopologyType(item.type)) return applyTopology(item);
  if (isFlowType(item.type)) return applyFlowOperation(item);
  if (['creer_machine', 'demarrer_machine', 'arreter_machine'].includes(item.type))
    return applyMachine(item, params);
  if (item.type === 'appliquer_modele') return applyPolicy(params);
  if (item.type === 'retirer_modele') return removeInstanceOnController(params);
  if (item.type === 'annuler') return processRollback(item, params);
  return processReconciliation(params);
}
async function verify(item: OperationRow, params: Record<string, unknown>): Promise<void> {
  if (isTopologyType(item.type)) return verifyTopology(item);
  if (isFlowType(item.type)) return verifyFlowOperation(item);
  if (['creer_machine', 'demarrer_machine', 'arreter_machine'].includes(item.type))
    return verifyMachine(item, params);
  if (item.type === 'appliquer_modele') return verifyPolicy(params);
  if (item.type === 'retirer_modele') return verifyInstanceRemoved(params);
}
async function compensate(item: OperationRow, params: Record<string, unknown>): Promise<boolean> {
  if (isTopologyType(item.type)) return compensateTopology(item);
  if (isFlowType(item.type)) return compensateFlowOperation(item);
  if (['creer_machine', 'demarrer_machine', 'arreter_machine'].includes(item.type))
    return compensateMachine(item);
  if (item.type === 'appliquer_modele') return compensatePolicy(params);
  if (item.type === 'retirer_modele') {
    await restoreInstanceOnController(params);
    return true;
  }
  return false; // annuler, reconcilier : rien à rétablir automatiquement
}
const message = (error: unknown): string =>
  error instanceof Error ? error.message : 'Erreur inconnue.';

async function rollbackPhase(
  item: OperationRow,
  params: Record<string, unknown>,
  cause: unknown,
): Promise<void> {
  await saveOperation(
    item,
    'retour_arriere',
    { nom: 'retour_arriere', statut: 'en_cours' },
    message(cause),
  );
  try {
    if (!(await compensate(item, params))) throw new Error('RETOUR_ARRIERE_IMPOSSIBLE');
    await saveOperation(item, 'annulee', { nom: 'retour_arriere', statut: 'ok' }, message(cause));
  } catch (compensationError) {
    await saveOperation(
      item,
      'echec',
      { nom: 'retour_arriere', statut: 'echec' },
      `${message(cause)} | retour arrière impossible : ${message(compensationError)}`,
    );
  }
}

/** Un modèle refusé ou en échec ne laisse pas de brouillons orphelins : seules les règles jamais appliquées sont écartées. */
async function discardDrafts(item: OperationRow, params: Record<string, unknown>): Promise<void> {
  if (item.type !== 'appliquer_modele' || typeof params.instance_id !== 'string') return;
  await sequelize.query(
    "UPDATE regles_flux SET etat='supprime', modifie_le=NOW(3) WHERE instance_politique_id=:id AND etat='brouillon'",
    { replacements: { id: params.instance_id } },
  );
}

async function runOperationUnsafe(job: Job<OperationJob>): Promise<void> {
  const item = await operation(job.data.operationId);
  if (item.statut !== 'en_attente') return; // déjà traitée (relance de la file)
  const params = jsonObject(item.parametres) ?? {};
  const began = Date.now();
  let lock: LockHandle | undefined;
  try {
    await saveOperation(item, 'validation', { nom: 'validation', statut: 'en_cours' });
    try {
      lock = await acquireLocks(lockStore, await lockKeysFor(item, params), {
        ttlMs: config.OPERATION_LOCK_TTL_MS,
        waitMs: config.OPERATION_LOCK_WAIT_MS,
      });
      await validate(item, params);
    } catch (error) {
      // RG8 : élément verrouillé → refus explicite ; l'opération ne reste jamais « en attente ».
      const detail = error instanceof TargetBusyError ? 'TARGET_BUSY' : message(error);
      await saveOperation(
        item,
        'refusee',
        { nom: 'validation', statut: 'refus', duree_ms: Date.now() - began },
        detail,
      );
      await discardDrafts(item, params);
      return;
    }
    await saveOperation(item, 'application', { nom: 'application', statut: 'en_cours' });
    try {
      lock.assertHeld();
      await apply(item, params);
      await saveOperation(item, 'verification', { nom: 'verification', statut: 'en_cours' });
      await verify(item, params);
      lock.assertHeld();
    } catch (error) {
      await rollbackPhase(item, params, error);
      await discardDrafts(item, params);
      return;
    }
    await saveOperation(item, 'appliquee', {
      nom: 'terminee',
      statut: 'ok',
      duree_ms: Date.now() - began,
    });
  } finally {
    await lock?.release();
  }
}

/** Filet de sécurité : une exception inattendue ne doit jamais laisser une opération bloquée dans un état actif. */
async function runOperation(job: Job<OperationJob>): Promise<void> {
  try {
    await runOperationUnsafe(job);
  } catch (error) {
    await sequelize
      .query(
        "UPDATE operations SET statut='echec', erreur=:error, fin=NOW(3), modifie_le=NOW(3) WHERE id=:id AND statut NOT IN ('appliquee','refusee','annulee','echec')",
        {
          replacements: {
            id: job.data.operationId,
            error: JSON.stringify({ detail: `ERREUR_INTERNE:${message(error)}`.slice(0, 300) }),
          },
        },
      )
      .catch(() => undefined);
    throw error;
  }
}
const worker = new Worker<OperationJob>('sdn-operations', runOperation, {
  connection: queueConnection,
  concurrency: 4,
  lockDuration: 60_000,
});
worker.on('ready', () => process.stdout.write('Worker SDN prêt ; file des opérations active.\n'));
worker.on('failed', (job, error) =>
  process.stderr.write(
    `operation=${job?.data.operationId ?? 'unknown'} worker_error=${error.name}:${error.message.slice(0, 200)}\n`,
  ),
);

let reconciliationBusy = false;
async function enqueueSystemReconciliation(
  reportId: string,
  hostId: string,
  params: Record<string, unknown>,
): Promise<void> {
  const [author] = await rows<{ id: string; email: string }>(
    "SELECT id,email FROM utilisateurs WHERE role='administrateur' AND etat='actif' ORDER BY cree_le LIMIT 1",
    {},
  );
  if (!author) return;
  const target = await rows<{ id: string }>(
    "SELECT id FROM operations WHERE cible_type='hotes' AND cible_id=:host AND statut IN (:statuses) AND type='reconcilier' LIMIT 1",
    { host: hostId, statuses: activeOperationStatuses },
  );
  if (target.length) return;
  const idempotencyKey = `system-reconcile:${reportId}:${params.only_flows === true ? 'flows' : 'all'}`;
  const duplicate = await rows<{ id: string }>(
    'SELECT id FROM operations WHERE auteur_id=:author AND cle_idempotence=:key LIMIT 1',
    { author: author.id, key: idempotencyKey },
  );
  if (duplicate.length) return;
  const id = randomUUID();
  const jobParams = { ...params, report_id: reportId };
  await sequelize.query(
    `INSERT INTO operations (id,type,cible_type,cible_id,parametres,etat_precedent,etapes,statut,erreur,auteur_id,operation_parente_id,cle_idempotence,debut)
     VALUES (:id,'reconcilier','hotes',:host,:params,NULL,JSON_ARRAY(),'en_attente',NULL,:author,NULL,:key,NOW(3))`,
    {
      replacements: {
        id,
        host: hostId,
        params: JSON.stringify(jobParams),
        author: author.id,
        key: idempotencyKey,
      },
    },
  );
  await appendAudit({
    authorId: author.id,
    authorEmail: author.email,
    action: 'operation.created',
    targetType: 'hotes',
    targetId: hostId,
    operationId: id,
    after: { type: 'reconcilier', statut: 'en_attente', systeme: true },
  });
  await publishSdnEvent({
    type: 'operation.updated',
    minimum_role: 'operateur',
    data: { id, type: 'reconcilier', statut: 'en_attente', cible: { type: 'hotes', id: hostId } },
  });
  try {
    await operationsQueue.add(
      'execute',
      { operationId: id },
      { jobId: id, attempts: 1, removeOnComplete: 1000, removeOnFail: 1000 },
    );
  } catch (error) {
    await sequelize.query(
      "UPDATE operations SET statut='echec', erreur=:error, fin=NOW(3) WHERE id=:id",
      {
        replacements: {
          id,
          error: JSON.stringify({
            detail: error instanceof Error ? error.message : 'File indisponible.',
          }),
        },
      },
    );
    throw error;
  }
}

async function reconcileOnSchedule(): Promise<void> {
  if (reconciliationBusy) return;
  reconciliationBusy = true;
  try {
    const report = await runReconciliation();
    const drifts = report.ecarts.filter((item) => item.kind !== 'NON_GERE');
    if (
      config.AUTO_CORRECT_DRIFT === 'true' &&
      drifts.length > 0 &&
      drifts.every((item) => item.corrigeable)
    ) {
      await enqueueSystemReconciliation(report.id, report.host_id, {});
    }
  } catch (error) {
    process.stderr.write(
      `reconciliation_error=${error instanceof Error ? error.message : 'unknown'}\n`,
    );
  } finally {
    reconciliationBusy = false;
  }
}

async function watchControllerRestart(): Promise<void> {
  try {
    const health = await controllerClient.request<{ started_at?: string }>('/health');
    if (!health.started_at) return;
    const key = 'sdn:controller:started-at:v1';
    const previous = await lockStore.get(key);
    if (!previous) {
      await lockStore.set(key, health.started_at);
      return;
    }
    if (previous === health.started_at) return;
    await lockStore.set(key, health.started_at);
    const report = await runReconciliation();
    const missingFlows = report.ecarts.filter(
      (item) => item.type === 'flow' && ['MANQUANT', 'DIVERGENT'].includes(item.kind),
    );
    if (config.AUTO_RESYNC_ON_RECONNECT === 'true' && missingFlows.length)
      await enqueueSystemReconciliation(report.id, report.host_id, {
        only_flows: true,
        cause: 'controller_restarted',
      });
  } catch {
    /* Temporary controller outages are handled by the next health poll. */
  }
}
const reconcileTimer = setInterval(() => {
  void reconcileOnSchedule();
}, config.RECONCILE_INTERVAL_SEC * 1000);
reconcileTimer.unref();
const controllerWatchTimer = setInterval(() => {
  void watchControllerRestart();
}, 5_000);
controllerWatchTimer.unref();
void reconcileOnSchedule();
void watchControllerRestart();

async function shutdown(): Promise<void> {
  clearInterval(reconcileTimer);
  clearInterval(controllerWatchTimer);
  await worker.close();
  await operationsQueue.close();
  await lockStore.quit();
  await closeEventPublisher();
  await sequelize.close();
}
// Arrêt propre puis sortie explicite : un minuteur ou une connexion résiduelle ne doit pas laisser un worker orphelin.
const stop = (): void => {
  setTimeout(() => process.exit(1), 10_000).unref();
  void shutdown().then(
    () => process.exit(0),
    () => process.exit(1),
  );
};
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
