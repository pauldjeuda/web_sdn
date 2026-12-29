import { randomUUID } from 'node:crypto';
import type { Request, Response, Router } from 'express';
import { QueryTypes, type Transaction } from 'sequelize';
import {
  compileFirewall,
  compileIsolation,
  compileRateLimit,
  computeImpact,
  detectConflicts,
  protectsManagement,
  type NetworkModel,
  type PolicyResult,
  type RuleSpec,
} from '@sdn/netmodel';
import { policyRequestSchema, type PolicyRequest } from '@sdn/shared';
import { sequelize, type User } from './db.js';
import { protectedConfig } from './flows-ops.js';
import { loadActiveRules, loadNetworkModel } from './network-model.js';

type Deps = {
  problem: (
    res: Response,
    status: number,
    code: string,
    detail: string,
    extra?: Record<string, unknown>,
  ) => Response;
  selectRows: <T extends object>(
    sql: string,
    replacements?: Record<string, unknown>,
  ) => Promise<T[]>;
  validIdempotency: (req: Request) => string | undefined;
  publishOperation: (
    id: string,
    input: { type: string; targetType: string; targetId: string; user: User },
  ) => Promise<void>;
  activeOperationOnMachines: (ids: string[]) => Promise<string | undefined>;
};
type MachineRow = { id: string; switch_id: string; adresse_mac: string; nom: string };
type Conflict = { code: string; rules: string[] };
type Assessment = {
  compiled: PolicyResult;
  machineIds: string[];
  impact: ReturnType<typeof computeImpact>;
  violations: Conflict[];
  avertissements: Conflict[];
};
const decode = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value);
class PolicyError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
const machineIdsOf = (request: PolicyRequest): string[] =>
  request.code === 'isolation' ? request.parametres.machines : [request.parametres.machine];

/** Plus petit identifiant de meter libre sur le switch (parmi les règles non supprimées, brouillons compris). */
async function freeMeterId(switchId: string, transaction?: Transaction): Promise<number> {
  const found = await sequelize.query<{ actions: unknown }>(
    "SELECT actions FROM regles_flux WHERE switch_id=:switch AND etat<>'supprime'",
    {
      replacements: { switch: switchId },
      type: QueryTypes.SELECT,
      ...(transaction ? { transaction } : {}),
    },
  );
  const used = new Set<number>();
  for (const row of found)
    for (const action of (decode(row.actions) as Array<{
      type: string;
      meter_id?: number;
    }> | null) ?? [])
      if (action.type === 'meter' && action.meter_id) used.add(action.meter_id);
  for (let id = 1; id < 4096; id += 1) if (!used.has(id)) return id;
  throw new PolicyError('QUOTA_EXCEEDED', 409, 'Plus aucun meter disponible sur ce switch.');
}

export function registerPolicyRoutes(api: Router, deps: Deps): void {
  const { problem, selectRows, validIdempotency, publishOperation, activeOperationOnMachines } =
    deps;

  async function assess(request: PolicyRequest, transaction?: Transaction): Promise<Assessment> {
    const machineIds = machineIdsOf(request);
    const machines = await selectRows<MachineRow>(
      'SELECT id,switch_id,adresse_mac,nom FROM machines WHERE id IN (:ids) AND supprime_le IS NULL',
      { ids: machineIds },
    );
    if (machines.length !== machineIds.length)
      throw new PolicyError('NOT_FOUND', 404, 'Une machine sélectionnée est introuvable.');
    const refs = machines.map((item) => ({
      id: item.id,
      switch_id: item.switch_id,
      mac: item.adresse_mac,
    }));
    let compiled: PolicyResult;
    try {
      if (request.code === 'isolation') compiled = compileIsolation(request.parametres, refs);
      else if (request.code === 'pare_feu_simple')
        compiled = compileFirewall(request.parametres, refs);
      else
        compiled = compileRateLimit(
          { ...request.parametres, meter_id: await freeMeterId(refs[0]!.switch_id, transaction) },
          refs,
        );
    } catch (error) {
      if (error instanceof PolicyError) throw error;
      throw new PolicyError(
        'VALIDATION_FAILED',
        422,
        error instanceof Error ? error.message : 'Paramètres invalides.',
      );
    }

    const violations: Conflict[] = [];
    const warnings: Conflict[] = [];
    for (const rule of compiled.regles) {
      if (!protectsManagement(rule, protectedConfig))
        violations.push({ code: 'RULE_PROTECTED_MANAGEMENT', rules: [rule.nom] });
      for (const conflict of detectConflicts(rule, await loadActiveRules(rule.switch_id))) {
        const entry = { code: conflict.code, rules: [rule.nom, ...conflict.rules.slice(1)] };
        (conflict.severity === 'bloquant' ? violations : warnings).push(entry);
      }
    }
    const model: NetworkModel = await loadNetworkModel();
    const after: NetworkModel = { ...model, regles: [...model.regles, ...compiled.regles] };
    return {
      compiled,
      machineIds,
      impact: computeImpact(model, after).filter((item) => item.avant !== item.apres),
      violations,
      avertissements: warnings,
    };
  }
  const fail = (res: Response, error: unknown): Response => {
    if (error instanceof PolicyError) return problem(res, error.status, error.code, error.message);
    throw error;
  };

  api.get('/policies/templates', async (_req, res) => {
    const items = await selectRows<{
      code: string;
      nom: string;
      description: string;
      schema_parametres: unknown;
    }>(
      'SELECT code,nom,description,schema_parametres FROM modeles_politiques WHERE actif=TRUE ORDER BY code',
    );
    res.json({
      items: items.map((item) => ({ ...item, schema_parametres: decode(item.schema_parametres) })),
      total: items.length,
    });
  });
  api.post('/policies/preview', async (req, res) => {
    const parsed = policyRequestSchema.safeParse(req.body);
    if (!parsed.success)
      return problem(res, 422, 'VALIDATION_FAILED', 'Les paramètres du modèle sont invalides.', {
        violations: parsed.error.issues,
      });
    try {
      const result = await assess(parsed.data);
      return res.json({
        code: parsed.data.code,
        regles: result.compiled.regles,
        meters: result.compiled.meters,
        impact: result.impact,
        violations: result.violations,
        avertissements: result.avertissements,
        requires_acknowledgement: result.avertissements.length > 0,
      });
    } catch (error) {
      return fail(res, error);
    }
  });
  api.post('/policies/apply', async (req, res) => {
    const parsed = policyRequestSchema.safeParse(req.body);
    if (!parsed.success)
      return problem(res, 422, 'VALIDATION_FAILED', 'Les paramètres du modèle sont invalides.', {
        violations: parsed.error.issues,
      });
    const key = validIdempotency(req);
    if (!key)
      return problem(res, 422, 'VALIDATION_FAILED', 'L’en-tête Idempotency-Key est requis.');
    const duplicate = await selectRows<{ id: string }>(
      'SELECT id FROM operations WHERE auteur_id=:author AND cle_idempotence=:key LIMIT 1',
      { author: req.user?.id, key },
    );
    if (duplicate[0])
      return res
        .status(202)
        .setHeader('Location', `/api/v1/operations/${duplicate[0].id}`)
        .json({ operation_id: duplicate[0].id, status: 'en_attente', duplicate: true });
    const request = parsed.data;
    const machineIds = machineIdsOf(request);
    const busy = await activeOperationOnMachines(machineIds);
    if (busy)
      return problem(
        res,
        409,
        'TARGET_BUSY',
        'Une opération est déjà en cours sur une des machines choisies.',
        { operation_id: busy },
      );
    const instanceId = randomUUID();
    const operationId = randomUUID();
    const flowIds: number[] = [];
    let payload: Assessment | undefined;
    try {
      await sequelize.transaction(async (transaction) => {
        // Le verrou de ligne sur le switch sérialise l'attribution des identifiants de meter.
        const owner = await selectRows<{ switch_id: string }>(
          'SELECT switch_id FROM machines WHERE id=:id AND supprime_le IS NULL',
          { id: machineIds[0] },
        );
        if (owner[0])
          await sequelize.query('SELECT id FROM switches WHERE id=:id FOR UPDATE', {
            replacements: { id: owner[0].switch_id },
            type: QueryTypes.SELECT,
            transaction,
          });
        const result = await assess(request, transaction);
        payload = result;
        if (result.violations.length)
          throw new PolicyError(
            result.violations[0]!.code,
            409,
            'Le modèle contient une règle interdite ou en conflit.',
          );
        if (result.avertissements.length && !request.acknowledgeWarnings)
          throw new PolicyError(
            'WARNINGS_NOT_ACKNOWLEDGED',
            409,
            'Des avertissements doivent être acquittés avant d’appliquer le modèle.',
          );
        for (const rule of result.compiled.regles) {
          await sequelize.query(
            `INSERT INTO regles_flux (switch_id,nom,priorite,table_id,criteres,actions,source,modele_id,instance_politique_id,etat,statut_sync,cree_par)
             VALUES (:switch,:name,:priority,:tableId,:criteria,:actions,'modele',(SELECT id FROM modeles_politiques WHERE code=:code),:instance,'brouillon','a_appliquer',:author)`,
            {
              replacements: {
                switch: rule.switch_id,
                name: rule.nom,
                priority: rule.priorite,
                tableId: rule.table_id,
                criteria: JSON.stringify(rule.criteres),
                actions: JSON.stringify(rule.actions),
                code: request.code,
                instance: instanceId,
                author: req.user?.id,
              },
              transaction,
            },
          );
          const [inserted] = await sequelize.query<{ id: number }>(
            'SELECT LAST_INSERT_ID() AS id',
            { type: QueryTypes.SELECT, transaction },
          );
          if (inserted) flowIds.push(inserted.id);
        }
        const params = {
          instance_id: instanceId,
          code: request.code,
          flow_ids: flowIds,
          machine_ids: machineIds,
          meters: result.compiled.meters,
          ...(request.code === 'isolation' ? { mode: request.parametres.mode } : {}),
          parametres: request.parametres,
        };
        await sequelize.query(
          `INSERT INTO operations (id,type,cible_type,cible_id,parametres,etat_precedent,etapes,statut,erreur,auteur_id,cle_idempotence,debut)
           VALUES (:id,'appliquer_modele','policies',:target,:params,:snapshot,JSON_ARRAY(),'en_attente',NULL,:author,:key,NOW(3))`,
          {
            replacements: {
              id: operationId,
              target: instanceId,
              params: JSON.stringify(params),
              snapshot: JSON.stringify({ impact: result.impact }),
              author: req.user?.id,
              key,
            },
            transaction,
          },
        );
      });
    } catch (error) {
      return fail(res, error);
    }
    await publishOperation(operationId, {
      type: 'appliquer_modele',
      targetType: 'policies',
      targetId: instanceId,
      user: req.user as User,
    });
    return res
      .status(202)
      .setHeader('Location', `/api/v1/operations/${operationId}`)
      .json({
        operation_id: operationId,
        instance_id: instanceId,
        status: 'en_attente',
        impact: payload?.impact ?? [],
      });
  });

  api.get('/policies/instances', async (_req, res) => {
    const items = await selectRows<{
      operation_id: string;
      instance_id: string;
      parametres: unknown;
      cree_le: string;
      regles: number;
    }>(
      `SELECT o.id AS operation_id, o.cible_id AS instance_id, o.parametres, o.cree_le,
              (SELECT COUNT(*) FROM regles_flux r WHERE r.instance_politique_id=o.cible_id AND r.etat<>'supprime') AS regles
       FROM operations o WHERE o.type='appliquer_modele' AND o.statut='appliquee' HAVING regles > 0 ORDER BY o.cree_le DESC`,
    );
    res.json({
      items: items.map((item) => {
        const params = decode(item.parametres) as Record<string, unknown>;
        return {
          operation_id: item.operation_id,
          instance_id: item.instance_id,
          code: params.code,
          machine_ids: params.machine_ids,
          parametres: params.parametres ?? {},
          meters: params.meters ?? [],
          regles: Number(item.regles),
          cree_le: item.cree_le,
        };
      }),
      total: items.length,
    });
  });
  api.delete('/policies/instances/:id', async (req, res) => {
    const instanceId = String(req.params.id);
    const [original] = await selectRows<{ id: string; parametres: unknown }>(
      "SELECT id,parametres FROM operations WHERE type='appliquer_modele' AND statut='appliquee' AND cible_id=:id LIMIT 1",
      { id: instanceId },
    );
    if (!original) return problem(res, 404, 'NOT_FOUND', 'Instance de modèle introuvable.');
    const key = validIdempotency(req);
    if (!key)
      return problem(res, 422, 'VALIDATION_FAILED', 'L’en-tête Idempotency-Key est requis.');
    const duplicate = await selectRows<{ id: string }>(
      'SELECT id FROM operations WHERE auteur_id=:author AND cle_idempotence=:key LIMIT 1',
      { author: req.user?.id, key },
    );
    if (duplicate[0])
      return res
        .status(202)
        .setHeader('Location', `/api/v1/operations/${duplicate[0].id}`)
        .json({ operation_id: duplicate[0].id, status: 'en_attente', duplicate: true });
    const params = decode(original.parametres) as { machine_ids?: string[] };
    const busy = await activeOperationOnMachines(params.machine_ids ?? []);
    if (busy)
      return problem(res, 409, 'TARGET_BUSY', 'Une opération est déjà en cours sur ce modèle.', {
        operation_id: busy,
      });
    const [remaining] = await selectRows<{ total: number }>(
      "SELECT COUNT(*) AS total FROM regles_flux WHERE instance_politique_id=:id AND etat<>'supprime'",
      { id: instanceId },
    );
    if (!remaining?.total) return problem(res, 404, 'NOT_FOUND', 'Ce modèle n’est plus appliqué.');
    const operationId = randomUUID();
    await sequelize.query(
      `INSERT INTO operations (id,type,cible_type,cible_id,parametres,etat_precedent,etapes,statut,erreur,auteur_id,cle_idempotence,debut)
       VALUES (:id,'retirer_modele','policies',:target,:params,NULL,JSON_ARRAY(),'en_attente',NULL,:author,:key,NOW(3))`,
      {
        replacements: {
          id: operationId,
          target: instanceId,
          params: JSON.stringify({
            ...params,
            instance_id: instanceId,
            original_operation_id: original.id,
          }),
          author: req.user?.id,
          key,
        },
      },
    );
    await publishOperation(operationId, {
      type: 'retirer_modele',
      targetType: 'policies',
      targetId: instanceId,
      user: req.user as User,
    });
    return res
      .status(202)
      .setHeader('Location', `/api/v1/operations/${operationId}`)
      .json({ operation_id: operationId, status: 'en_attente' });
  });
}
export type { RuleSpec };
