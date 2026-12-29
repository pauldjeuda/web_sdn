import type { Request, Router } from 'express';
import { z } from 'zod';
import { appendAudit } from './audit.js';
import { controllerClient, infraClient } from './integrations.js';
import { listAlerts } from './alerts.js';
import { linkThroughputs } from './metrics-routes.js';
import {
  METRICS_RETENTION_HOURS,
  readActiveAlerts,
  readLatestPorts,
  readMetricHistory,
} from './monitoring.js';
import { readHistory, readLastReport, runReconciliation } from './reconciliation.js';
import type { User } from './db.js';
import { ACTIVE_STATUSES } from './operation-states.js';
import type { Problem, SelectRows } from './route-types.js';

type Deps = {
  problem: Problem;
  selectRows: SelectRows;
  queueOperation: (input: {
    type: string;
    targetType: string;
    targetId: string;
    user: User;
    params: Record<string, unknown>;
    snapshot?: unknown;
    idempotencyKey: string;
  }) => Promise<{ id: string; duplicate: boolean }>;
  validIdempotency: (req: Request) => string | undefined;
};

type DbMachine = {
  id: string;
  hote_id: string;
  switch_id: string;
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
  version: number;
  switch_nom?: string;
  dpid?: string;
};
type DbOperation = {
  id: string;
  type: string;
  cible_type: string;
  cible_id: string;
  parametres: unknown;
  etat_precedent: unknown;
  etapes: unknown;
  statut: string;
  annulee_par_id: string | null;
  operation_parente_id: string | null;
  cree_le: Date;
  debut: Date;
  fin: Date | null;
  duree_ms: number | null;
  erreur: unknown;
};
const ACTIVE_SQL = ACTIVE_STATUSES.map((status) => "'" + status + "'").join(',');
function decoded<T>(value: T | string | null): T | null {
  return value === null ? null : typeof value === 'string' ? (JSON.parse(value) as T) : value;
}
export function registerMonitoringRoutes(api: Router, deps: Deps): void {
  const { problem, selectRows, queueOperation, validIdempotency } = deps;
  api.get('/topology', async (_req, res) => {
    try {
      const [
        infra,
        observedSwitches,
        observedLinks,
        hosts,
        desiredSwitches,
        desiredMachines,
        desiredLinks,
        latestPorts,
      ] = await Promise.all([
        infraClient.request<{
          bridges: Array<Record<string, unknown>>;
          vms: Array<Record<string, unknown>>;
        }>('/inspect'),
        controllerClient.request<Array<Record<string, unknown>>>('/switches'),
        controllerClient.request<Array<Record<string, unknown>>>('/links'),
        selectRows<Record<string, unknown>>(
          'SELECT id,nom,mode,etat,derniere_vue FROM hotes WHERE supprime_le IS NULL ORDER BY nom',
        ),
        selectRows<Record<string, unknown>>(
          'SELECT * FROM switches WHERE supprime_le IS NULL ORDER BY nom',
        ),
        selectRows<DbMachine>('SELECT * FROM machines WHERE supprime_le IS NULL ORDER BY nom'),
        selectRows<Record<string, unknown>>(
          'SELECT * FROM liens WHERE supprime_le IS NULL ORDER BY id',
        ),
        readLatestPorts().catch(() => null),
      ]);
      const ruleCounts = new Map(
        (
          await selectRows<{ switch_id: string; total: number }>(
            "SELECT switch_id, COUNT(*) AS total FROM regles_flux WHERE etat='applique' GROUP BY switch_id",
          )
        ).map((row) => [row.switch_id, Number(row.total)]),
      );
      const throughputs = linkThroughputs(
        desiredLinks as never,
        desiredSwitches as never,
        observedLinks as never,
        latestPorts?.ports ?? null,
      );
      const bridgeByName = new Map(infra.bridges.map((bridge) => [String(bridge.name), bridge]));
      const actualVmById = new Map(infra.vms.map((vm) => [String(vm.id), vm]));
      const switchById = new Map(desiredSwitches.map((sw) => [String(sw.id), sw]));
      const switches = desiredSwitches.map((sw) => {
        const connected = observedSwitches.some(
          (item) => item.dpid === sw.dpid && item.connected === true,
        );
        const bridge = bridgeByName.get(String(sw.nom));
        return {
          id: sw.id,
          nom: sw.nom,
          dpid: sw.dpid,
          ui_position: sw.ui_position ?? null,
          etat: connected ? 'actif' : 'deconnecte',
          statut_sync: bridge ? sw.statut_sync : 'ecart',
          nombre_regles: ruleCounts.get(String(sw.id)) ?? 0,
          ports: bridge?.ports ?? [],
        };
      });
      const machines = desiredMachines.map((machine) => {
        const actual = actualVmById.get(machine.id);
        return {
          ...machine,
          ip: machine.adresse_ip,
          mac: machine.adresse_mac,
          switch_id: machine.switch_id,
          etat: actual?.state === 'running' ? 'demarree' : actual ? 'arretee' : machine.etat,
          statut_sync: actual ? machine.statut_sync : 'ecart',
          vcpu: machine.vcpu,
          memoire_mo: machine.memoire_mo,
        };
      });
      const links = desiredLinks.map((link, index) => {
        const a = switchById.get(String(link.extremite_a_id));
        const b = switchById.get(String(link.extremite_b_id));
        const observed = observedLinks.find((candidate) => {
          const from = candidate.src as { dpid?: string } | undefined;
          const to = candidate.dst as { dpid?: string } | undefined;
          return Boolean(
            a &&
              b &&
              ((from?.dpid === a.dpid && to?.dpid === b.dpid) ||
                (from?.dpid === b.dpid && to?.dpid === a.dpid)),
          );
        });
        return {
          id: link.id,
          type: link.type,
          etat: observed && (observed as { state?: string }).state === 'up' ? 'actif' : 'en_panne',
          statut_sync: observed ? link.statut_sync : 'ecart',
          src: observed ? (observed as { src: unknown }).src : { dpid: a?.dpid },
          dst: observed ? (observed as { dst: unknown }).dst : { dpid: b?.dpid },
          debit_mbps: throughputs.get(String(link.id))
            ? Number(((throughputs.get(String(link.id))?.total_bps ?? 0) / 1_000_000).toFixed(3))
            : null,
          a_id: link.extremite_a_id,
          b_id: link.extremite_b_id,
          debit_max_mbps: link.debit_max_mbps ?? null,
          index,
        };
      });
      const ecarts = [...switches, ...machines, ...links]
        .filter((item) => item.statut_sync === 'ecart')
        .map((item) => ({ cible_id: item.id, statut: 'ecart' }));
      res.json({ version: Date.now(), hotes: hosts, switches, machines, liens: links, ecarts });
    } catch (error) {
      res.status(503).json({
        code: 'ADAPTER_UNAVAILABLE',
        detail: error instanceof Error ? error.message : 'Adaptateur indisponible.',
      });
    }
  });
  api.get('/metrics/summary', async (_req, res) => {
    try {
      const [inspect, switches, flowCount, pending, history, alerts] = await Promise.all([
        infraClient.request<{ bridges: unknown[]; vms: Array<{ state: string }> }>('/inspect'),
        controllerClient.request<Array<{ connected: boolean }>>('/switches'),
        selectRows<{ total: number }>(
          "SELECT COUNT(*) AS total FROM regles_flux WHERE etat='applique'",
        ),
        selectRows<{ total: number }>(
          "SELECT COUNT(*) AS total FROM operations WHERE statut IN ('en_attente','validation','application','verification','retour_arriere')",
        ),
        readMetricHistory(60),
        readActiveAlerts(),
      ]);
      const latest = history.at(-1);
      const first = history[0];
      // Sans base de comparaison significative (compteurs à zéro au départ), aucun pourcentage n'est affiché.
      const trend = (
        start: number | undefined,
        end: number | undefined,
        floor: number,
      ): number | null =>
        start !== undefined && end !== undefined && start >= floor
          ? Number((((end - start) / start) * 100).toFixed(1))
          : null;
      res.json({
        machines_actives: inspect.vms.filter((vm) => vm.state === 'running').length,
        switches_connectes: switches.filter((item) => item.connected).length,
        regles_actives: flowCount[0]?.total ?? 0,
        alertes_ouvertes: alerts.length,
        operations_en_cours: pending[0]?.total ?? 0,
        debit_total_bps: latest?.debit_total_bps ?? 0,
        tendances: {
          machines: trend(first?.machines_actives, latest?.machines_actives, 1),
          debit: trend(first?.debit_total_bps, latest?.debit_total_bps, 10_000),
        },
      });
    } catch {
      res.status(503).json({ code: 'ADAPTER_UNAVAILABLE' });
    }
  });
  const RETENTION_MINUTES = METRICS_RETENTION_HOURS * 60;
  const historyQuery = z.object({
    minutes: z.coerce.number().int().min(1).max(RETENTION_MINUTES).default(60),
  });
  api.get('/metrics/history', async (req, res) => {
    const parsed = historyQuery.safeParse(req.query);
    if (!parsed.success)
      return problem(
        res,
        422,
        'VALIDATION_FAILED',
        `La fenêtre doit être comprise entre 1 et ${RETENTION_MINUTES} minutes (24 h).`,
      );
    try {
      const items = await readMetricHistory(parsed.data.minutes);
      res.json({ items, total: items.length, retention_minutes: RETENTION_MINUTES });
    } catch {
      res
        .status(503)
        .json({ code: 'ADAPTER_UNAVAILABLE', detail: 'Historique de métriques indisponible.' });
    }
  });
  api.get('/metrics', async (req, res) => {
    const parsed = historyQuery.safeParse(req.query);
    if (!parsed.success)
      return problem(
        res,
        422,
        'VALIDATION_FAILED',
        `La fenêtre doit être comprise entre 1 et ${RETENTION_MINUTES} minutes (24 h).`,
      );
    try {
      const items = await readMetricHistory(parsed.data.minutes);
      res.json({
        items,
        total: items.length,
        fenetre_minutes: parsed.data.minutes,
        retention_minutes: RETENTION_MINUTES,
        dernier: items.at(-1) ?? null,
      });
    } catch {
      res
        .status(503)
        .json({ code: 'ADAPTER_UNAVAILABLE', detail: 'Historique de métriques indisponible.' });
    }
  });
  const alertsQuery = z.object({
    statut: z.enum(['ouverte', 'resolue', 'toutes']).default('ouverte'),
    limit: z.coerce.number().int().min(1).max(500).default(100),
  });
  api.get('/alerts', async (req, res) => {
    const parsed = alertsQuery.safeParse(req.query);
    if (!parsed.success)
      return problem(
        res,
        422,
        'VALIDATION_FAILED',
        'Filtre d’alertes invalide (statut : ouverte, resolue ou toutes).',
      );
    try {
      const items = await listAlerts(parsed.data.statut, parsed.data.limit);
      res.json({ items, total: items.length });
    } catch {
      res
        .status(503)
        .json({ code: 'ADAPTER_UNAVAILABLE', detail: 'État des alertes indisponible.' });
    }
  });
  api.get('/reconciliation', async (_req, res) => {
    try {
      res.json({ rapport: await readLastReport() });
    } catch {
      res
        .status(503)
        .json({ code: 'ADAPTER_UNAVAILABLE', detail: 'Rapport de réconciliation indisponible.' });
    }
  });
  api.post('/reconciliation/run', async (req, res) => {
    try {
      const report = await runReconciliation();
      await appendAudit({
        authorId: req.user?.id ?? null,
        authorEmail: req.user?.email ?? 'systeme@sdn.local',
        action: 'reconciliation.run',
        targetType: 'hotes',
        targetId: report.host_id,
        after: { report_id: report.id, ecarts: report.total },
      });
      return res.status(202).json({ status: 'terminee', rapport: report });
    } catch (error) {
      return res.status(503).json({
        code: 'ADAPTER_UNAVAILABLE',
        detail: error instanceof Error ? error.message : 'Réconciliation indisponible.',
      });
    }
  });
  const fixBody = z
    .object({
      cibles: z
        .array(
          z
            .object({
              type: z.enum(['switch', 'machine', 'link', 'flow']),
              id: z.string().min(1).max(80),
            })
            .strict(),
        )
        .min(1)
        .max(200)
        .optional(),
    })
    .strict();
  api.get('/reconciliation/history', async (req, res) => {
    const limit = Math.min(50, Math.max(1, Number(req.query.limit ?? 20) || 20));
    try {
      const items = await readHistory(limit);
      res.json({ items, total: items.length });
    } catch {
      res.status(503).json({
        code: 'ADAPTER_UNAVAILABLE',
        detail: 'Historique de réconciliation indisponible.',
      });
    }
  });
  api.post('/reconciliation/fix', async (req, res) => {
    const key = validIdempotency(req);
    if (!key)
      return problem(
        res,
        422,
        'VALIDATION_FAILED',
        'L’en-tête Idempotency-Key est requis (8 à 80 caractères).',
      );
    const report = await readLastReport();
    if (!report)
      return problem(
        res,
        409,
        'RECONCILIATION_NOT_RUN',
        'Lancez une comparaison avant de demander une correction.',
      );
    if (!report.total) return problem(res, 409, 'NO_DRIFT_FOUND', 'Aucun écart à corriger.');
    const selection = fixBody.safeParse(req.body ?? {});
    if (!selection.success)
      return problem(
        res,
        422,
        'VALIDATION_FAILED',
        'La sélection d’écarts à corriger est invalide.',
        { violations: selection.error.issues },
      );
    const cibles = selection.data.cibles;
    if (cibles) {
      const fixable = new Set(
        report.ecarts
          .filter((item) => item.corrigeable && item.kind !== 'NON_GERE')
          .map((item) => `${item.type}:${item.id}`),
      );
      const unknown = cibles.filter((item) => !fixable.has(`${item.type}:${item.id}`));
      if (unknown.length)
        return problem(
          res,
          422,
          'DRIFT_NOT_FIXABLE',
          'Certains écarts choisis n’existent pas dans le dernier rapport ou ne sont pas corrigeables.',
          { cibles: unknown },
        );
    }
    const [busyHost] = await selectRows<{ id: string }>(
      `SELECT id FROM operations WHERE type='reconcilier' AND cible_id=:host AND statut IN (${ACTIVE_SQL}) LIMIT 1`,
      { host: report.host_id },
    );
    if (busyHost)
      return problem(res, 409, 'TARGET_BUSY', 'Une correction est déjà en cours sur cet hôte.', {
        operation_id: busyHost.id,
      });
    const result = await queueOperation({
      type: 'reconcilier',
      targetType: 'hotes',
      targetId: report.host_id,
      user: req.user!,
      params: { report_id: report.id, ...(cibles ? { cibles } : {}) },
      idempotencyKey: key,
    });
    return res
      .status(202)
      .setHeader('Location', `/api/v1/operations/${result.id}`)
      .json({ operation_id: result.id, status: 'en_attente', duplicate: result.duplicate });
  });
  api.get('/operations', async (_req, res) => {
    const items = await selectRows<DbOperation>(
      'SELECT * FROM operations ORDER BY cree_le DESC LIMIT 100',
    );
    res.json({
      items: items.map((item) => ({
        ...item,
        parametres: decoded(item.parametres),
        etat_precedent: decoded(item.etat_precedent),
        etapes: decoded(item.etapes),
        erreur: decoded(item.erreur),
      })),
      total: items.length,
    });
  });
}
