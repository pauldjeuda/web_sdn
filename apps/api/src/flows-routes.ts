import type { Request, Response, Router } from 'express';
import { QueryTypes } from 'sequelize';
import {
  computeImpact,
  detectConflicts,
  protectsManagement,
  type NetworkModel,
  type RuleSpec,
} from '@sdn/netmodel';
import { createRuleSchema, ruleSchema, updateRuleSchema } from '@sdn/shared';
import { appendAudit } from './audit.js';
import { sequelize, type User } from './db.js';
import { ACTIVE_STATUSES } from './operation-states.js';
import { loadActiveRules, loadNetworkModel } from './network-model.js';
import { normalizeRule, protectedConfig } from './flows-ops.js';
import { runReconciliation } from './reconciliation.js';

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
type Row = {
  id: number;
  switch_id: string;
  nom: string;
  priorite: number;
  table_id: number;
  criteres: unknown;
  actions: unknown;
  etat: string;
  statut_sync: string;
  source: string;
  version: number;
};
const ACTIVE = ACTIVE_STATUSES.map((status) => `'${status}'`).join(',');
const decode = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value);
const audit = (
  req: Request,
  action: string,
  id: string,
  after: Record<string, unknown>,
): Promise<void> =>
  appendAudit({
    authorId: req.user?.id ?? null,
    authorEmail: req.user?.email ?? '',
    action,
    targetType: 'regles_flux',
    targetId: id,
    after,
    ip: req.ip ?? '',
    userAgent: req.get('user-agent') ?? '',
  });
const present = (row: Row): Record<string, unknown> => ({
  ...row,
  criteres: decode(row.criteres),
  actions: decode(row.actions),
});

/** CU5 : règles de circulation manuelles (CRUD, aperçu, conflits, application et retrait par opération). */
export function registerFlowRoutes(api: Router, deps: Deps): void {
  const { problem, selectRows, queueOperation, validIdempotency } = deps;
  const busy = async (id: string): Promise<string | undefined> =>
    (
      await selectRows<{ id: string }>(
        `SELECT id FROM operations WHERE cible_type='regles_flux' AND cible_id=:id AND statut IN (${ACTIVE}) LIMIT 1`,
        { id },
      )
    )[0]?.id;
  const switchExists = async (id: string): Promise<boolean> =>
    (await selectRows('SELECT id FROM switches WHERE id=:id AND supprime_le IS NULL', { id }))
      .length > 0;
  const find = async (id: string): Promise<Row | undefined> =>
    (
      await selectRows<Row>("SELECT * FROM regles_flux WHERE id=:id AND etat<>'supprime' LIMIT 1", {
        id,
      })
    )[0];

  /** Évalue une règle candidate : RG5, conflits (RG « pas de contradiction »), impact. `excludeId` : règle en cours de modification. */
  async function assess(candidate: RuleSpec, excludeId?: number) {
    const protectedOk = protectsManagement(candidate, protectedConfig);
    const existing = await loadActiveRules(candidate.switch_id, excludeId);
    const conflicts = detectConflicts(candidate, existing);
    return {
      protectedOk,
      violations: conflicts.filter((item) => item.severity === 'bloquant'),
      warnings: conflicts.filter((item) => item.severity === 'avertissement'),
      existing,
    };
  }
  const refusal = (
    res: Response,
    assessment: Awaited<ReturnType<typeof assess>>,
    acknowledged: boolean,
  ): Response | undefined => {
    if (!assessment.protectedOk)
      return problem(
        res,
        409,
        'RULE_PROTECTED_MANAGEMENT',
        'Cette règle pourrait couper l’accès de gestion.',
      );
    if (assessment.violations.length)
      return problem(
        res,
        409,
        assessment.violations[0]?.code ?? 'RULE_CONTRADICTION',
        'La règle entre en conflit avec une règle existante.',
        { violations: assessment.violations },
      );
    if (assessment.warnings.length && !acknowledged)
      return problem(
        res,
        409,
        'WARNINGS_NOT_ACKNOWLEDGED',
        'Des avertissements doivent être acquittés avant de continuer.',
        { avertissements: assessment.warnings },
      );
    return undefined;
  };

  api.get('/flows', async (_req, res) => {
    const items = await selectRows<Row>(
      "SELECT * FROM regles_flux WHERE etat<>'supprime' ORDER BY switch_id,priorite DESC,id",
    );
    res.json({ items: items.map(present), total: items.length });
  });
  api.post('/flows/preview', async (req, res) => {
    const parsed = ruleSchema.safeParse(req.body);
    if (!parsed.success)
      return problem(
        res,
        422,
        'VALIDATION_FAILED',
        'La règle contient des critères ou actions invalides.',
        { violations: parsed.error.issues },
      );
    const candidate = normalizeRule(parsed.data);
    if (!(await switchExists(candidate.switch_id)))
      return problem(res, 404, 'NOT_FOUND', 'Switch introuvable.');
    const assessment = await assess(candidate);
    if (!assessment.protectedOk)
      return problem(
        res,
        409,
        'RULE_PROTECTED_MANAGEMENT',
        'Cette règle pourrait couper l’accès de gestion.',
      );
    const model: NetworkModel = await loadNetworkModel();
    const after: NetworkModel = {
      ...model,
      regles: [...model.regles, { ...candidate, id: 'candidate' }],
    };
    const impact = computeImpact(model, after).filter((item) => item.avant !== item.apres);
    return res.json({
      regle: candidate,
      violations: assessment.violations,
      avertissements: assessment.warnings,
      requires_acknowledgement: assessment.warnings.length > 0,
      impact,
    });
  });
  api.get('/flows/:id', async (req, res) => {
    const row = await find(String(req.params.id));
    if (!row) return problem(res, 404, 'NOT_FOUND', 'Règle introuvable.');
    return res.json(present(row));
  });
  api.post('/flows', async (req, res) => {
    const parsed = createRuleSchema.safeParse(req.body);
    if (!parsed.success)
      return problem(
        res,
        422,
        'VALIDATION_FAILED',
        'La règle contient des critères ou actions invalides.',
        { violations: parsed.error.issues },
      );
    const { acknowledgeWarnings, ...input } = parsed.data;
    const candidate = normalizeRule(input);
    if (!(await switchExists(candidate.switch_id)))
      return problem(res, 404, 'NOT_FOUND', 'Switch introuvable.');
    const refused = refusal(res, await assess(candidate), acknowledgeWarnings);
    if (refused) return refused;
    const [duplicate] = await selectRows(
      "SELECT id FROM regles_flux WHERE switch_id=:s AND nom=:n AND etat<>'supprime' LIMIT 1",
      { s: candidate.switch_id, n: candidate.nom },
    );
    if (duplicate)
      return problem(
        res,
        409,
        'NAME_ALREADY_USED',
        'Une règle de ce nom existe déjà sur ce switch.',
      );
    await sequelize.query(
      `INSERT INTO regles_flux (switch_id,nom,priorite,table_id,criteres,actions,source,etat,statut_sync,cree_par) VALUES (:s,:n,:p,:t,:c,:a,'manuelle','brouillon','a_appliquer',:u)`,
      {
        replacements: {
          s: candidate.switch_id,
          n: candidate.nom,
          p: candidate.priorite,
          t: candidate.table_id,
          c: JSON.stringify(candidate.criteres),
          a: JSON.stringify(candidate.actions),
          u: req.user?.id,
        },
      },
    );
    const [inserted] = await sequelize.query<{ id: number }>('SELECT LAST_INSERT_ID() AS id', {
      type: QueryTypes.SELECT,
    });
    await audit(req, 'regle.creer', String(inserted?.id), {
      nom: candidate.nom,
      switch_id: candidate.switch_id,
    });
    const row = await find(String(inserted?.id));
    return res.status(201).json(row ? present(row) : { id: inserted?.id });
  });
  api.patch('/flows/:id', async (req, res) => {
    const row = await find(String(req.params.id));
    if (!row) return problem(res, 404, 'NOT_FOUND', 'Règle introuvable.');
    if (row.etat !== 'brouillon')
      return problem(
        res,
        409,
        'RULE_APPLIED',
        'Une règle appliquée ne se modifie pas : supprimez-la puis recréez-la.',
      );
    const parsed = updateRuleSchema.safeParse(req.body);
    if (!parsed.success)
      return problem(
        res,
        422,
        'VALIDATION_FAILED',
        'La règle contient des critères ou actions invalides.',
        { violations: parsed.error.issues },
      );
    const { acknowledgeWarnings, ...input } = parsed.data;
    const candidate = normalizeRule({ ...input, switch_id: row.switch_id });
    const refused = refusal(res, await assess(candidate, row.id), acknowledgeWarnings);
    if (refused) return refused;
    await sequelize.query(
      "UPDATE regles_flux SET nom=:n,priorite=:p,table_id=:t,criteres=:c,actions=:a,version=version+1,modifie_le=NOW(3) WHERE id=:id AND etat='brouillon'",
      {
        replacements: {
          n: candidate.nom,
          p: candidate.priorite,
          t: candidate.table_id,
          c: JSON.stringify(candidate.criteres),
          a: JSON.stringify(candidate.actions),
          id: row.id,
        },
      },
    );
    await audit(req, 'regle.modifier', String(row.id), { nom: candidate.nom });
    const updated = await find(String(row.id));
    return res.json(updated ? present(updated) : {});
  });
  api.delete('/flows/:id', async (req, res) => {
    const row = await find(String(req.params.id));
    if (!row) return problem(res, 404, 'NOT_FOUND', 'Règle introuvable.');
    const key = validIdempotency(req);
    if (!key)
      return problem(
        res,
        422,
        'VALIDATION_FAILED',
        'L’en-tête Idempotency-Key est requis (8 à 80 caractères).',
      );
    const active = await busy(String(row.id));
    if (active)
      return problem(res, 409, 'TARGET_BUSY', 'Une opération est déjà en cours sur cette règle.', {
        operation_id: active,
      });
    if (row.etat === 'brouillon') {
      await sequelize.query(
        "UPDATE regles_flux SET etat='supprime', modifie_le=NOW(3) WHERE id=:id AND etat='brouillon'",
        { replacements: { id: row.id } },
      );
      await audit(req, 'regle.supprimer_brouillon', String(row.id), { nom: row.nom });
      return res.status(200).json({ id: row.id, etat: 'supprime' });
    }
    const result = await queueOperation({
      type: 'supprimer_regle',
      targetType: 'regles_flux',
      targetId: String(row.id),
      user: req.user as User,
      params: { nom: row.nom, switch_id: row.switch_id },
      snapshot: present(row),
      idempotencyKey: key,
    });
    return res
      .status(202)
      .setHeader('Location', `/api/v1/operations/${result.id}`)
      .json({ operation_id: result.id, status: 'en_attente', duplicate: result.duplicate });
  });
  /** Réapplique une règle appliquée mais désynchronisée : l'écart est constaté à l'instant, puis corrigé par une opération de réconciliation ciblée sur cette seule règle. */
  api.post('/flows/:id/reapply', async (req, res) => {
    const row = await find(String(req.params.id));
    if (!row) return problem(res, 404, 'NOT_FOUND', 'Règle introuvable.');
    const key = validIdempotency(req);
    if (!key)
      return problem(
        res,
        422,
        'VALIDATION_FAILED',
        'L’en-tête Idempotency-Key est requis (8 à 80 caractères).',
      );
    if (row.etat !== 'applique')
      return problem(
        res,
        409,
        'RULE_NOT_APPLIED',
        'Seule une règle appliquée peut être réappliquée.',
      );
    const active = await busy(String(row.id));
    if (active)
      return problem(res, 409, 'TARGET_BUSY', 'Une opération est déjà en cours sur cette règle.', {
        operation_id: active,
      });
    const report = await runReconciliation();
    const drift = report.ecarts.find(
      (item) => item.type === 'flow' && item.id === String(row.id) && item.corrigeable,
    );
    if (!drift)
      return problem(res, 409, 'RULE_IN_SYNC', 'Cette règle est déjà synchronisée avec le switch.');
    const [host] = await selectRows<{ id: string }>(
      'SELECT id FROM hotes WHERE supprime_le IS NULL ORDER BY nom LIMIT 1',
    );
    const result = await queueOperation({
      type: 'reconcilier',
      targetType: 'hotes',
      targetId: host?.id ?? report.host_id,
      user: req.user as User,
      params: { report_id: report.id, cibles: [{ type: 'flow', id: String(row.id) }] },
      idempotencyKey: key,
    });
    return res
      .status(202)
      .setHeader('Location', `/api/v1/operations/${result.id}`)
      .json({ operation_id: result.id, status: 'en_attente', duplicate: result.duplicate });
  });
  api.post('/flows/:id/apply', async (req, res) => {
    const row = await find(String(req.params.id));
    if (!row) return problem(res, 404, 'NOT_FOUND', 'Règle introuvable.');
    const key = validIdempotency(req);
    if (!key)
      return problem(
        res,
        422,
        'VALIDATION_FAILED',
        'L’en-tête Idempotency-Key est requis (8 à 80 caractères).',
      );
    if (row.etat !== 'brouillon')
      return problem(res, 409, 'RULE_APPLIED', 'Cette règle est déjà appliquée.');
    const active = await busy(String(row.id));
    if (active)
      return problem(res, 409, 'TARGET_BUSY', 'Une opération est déjà en cours sur cette règle.', {
        operation_id: active,
      });
    const candidate = normalizeRule({
      switch_id: row.switch_id,
      nom: row.nom,
      priorite: row.priorite,
      table_id: row.table_id,
      criteres: decode(row.criteres),
      actions: decode(row.actions),
    } as RuleSpec);
    const acknowledged =
      req.body &&
      typeof req.body === 'object' &&
      (req.body as { acknowledgeWarnings?: unknown }).acknowledgeWarnings === true;
    const refused = refusal(res, await assess(candidate, row.id), acknowledged);
    if (refused) return refused;
    const result = await queueOperation({
      type: 'appliquer_regle',
      targetType: 'regles_flux',
      targetId: String(row.id),
      user: req.user as User,
      params: { nom: row.nom, switch_id: row.switch_id },
      snapshot: present(row),
      idempotencyKey: key,
    });
    return res
      .status(202)
      .setHeader('Location', `/api/v1/operations/${result.id}`)
      .json({ operation_id: result.id, status: 'en_attente', duplicate: result.duplicate });
  });
}
