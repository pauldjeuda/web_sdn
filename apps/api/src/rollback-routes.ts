import { randomUUID } from 'node:crypto';
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import { sequelize, type User } from './db.js';
import { RefusedError } from './infra-helpers.js';
import { ACTIVE_STATUSES } from './operation-states.js';
import {
  cascadeOf,
  describeRollback,
  loadOp,
  stepsOf,
  type Cascade,
  type OpRow,
} from './rollback.js';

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
};
const ACTIVE = ACTIVE_STATUSES.map((status) => `'${status}'`).join(',');
const bodySchema = z.object({ cascade: z.boolean().default(false) }).strict();
const view = (op: OpRow): Record<string, unknown> => ({
  operation_id: op.id,
  type: op.type,
  cible_type: op.cible_type,
  cible_id: op.cible_id,
  cree_le: op.cree_le,
  action: describeRollback(op),
});
const refusals: Record<string, string> = {
  OPERATION_NOT_ROLLBACKABLE: 'Ce type d’opération ne peut pas être annulé.',
  OPERATION_NOT_APPLIED: 'Seule une opération appliquée peut être annulée.',
  ALREADY_ROLLED_BACK: 'Cette opération a déjà été annulée.',
};

/** CU7 : aperçu et déclenchement du retour arrière, avec cascade explicite sur les opérations dépendantes. */
export function registerRollbackRoutes(api: Router, deps: Deps): void {
  const { problem, selectRows, validIdempotency, publishOperation } = deps;
  async function resolve(res: Response, id: string): Promise<{ cascade: Cascade } | undefined> {
    const op = await loadOp(id);
    if (!op) {
      problem(res, 404, 'NOT_FOUND', 'Opération introuvable.');
      return undefined;
    }
    try {
      return { cascade: await cascadeOf(op) };
    } catch (error) {
      if (error instanceof RefusedError) {
        problem(
          res,
          409,
          'OPERATION_NOT_ROLLBACKABLE',
          refusals[error.message] ?? 'Cette opération ne peut pas être annulée.',
          { motif: error.message },
        );
        return undefined;
      }
      throw error;
    }
  }

  api.get('/operations/:id/rollback-preview', async (req, res) => {
    const found = await resolve(res, String(req.params.id));
    if (!found) return;
    const { cascade } = found;
    const steps = stepsOf(cascade);
    res.json({
      operation_id: cascade.operation.id,
      rollbackable: true,
      plan: steps.map((op, index) => ({ ordre: index + 1, ...view(op) })),
      dependantes: cascade.dependantes.map(view),
      cascade_requise: cascade.dependantes.length > 0,
      ...(cascade.busy ? { operation_en_cours: cascade.busy } : {}),
    });
  });
  api.post('/operations/:id/rollback', async (req, res) => {
    const parsed = bodySchema.safeParse(req.body ?? {});
    if (!parsed.success)
      return problem(
        res,
        422,
        'VALIDATION_FAILED',
        'Corps invalide : { "cascade": booléen } attendu.',
        { violations: parsed.error.issues },
      );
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
    const found = await resolve(res, String(req.params.id));
    if (!found) return;
    const { cascade } = found;
    const steps = stepsOf(cascade);
    if (cascade.busy)
      return problem(
        res,
        409,
        'TARGET_BUSY',
        'Une opération est en cours sur les mêmes éléments.',
        { operation_id: cascade.busy },
      );
    if (cascade.dependantes.length && !parsed.data.cascade)
      return problem(
        res,
        409,
        'DEPENDENT_OPERATIONS',
        'Des opérations plus récentes dépendent de celle-ci : confirmez l’annulation en cascade.',
        { dependantes: cascade.dependantes.map(view), plan: steps.map(view) },
      );
    const pending = await selectRows<{ id: string }>(
      `SELECT id FROM operations WHERE type='annuler' AND statut IN (${ACTIVE}) AND JSON_OVERLAPS(JSON_EXTRACT(parametres,'$.steps'), CAST(:json AS JSON)) LIMIT 1`,
      { json: JSON.stringify(steps.map((op) => op.id)) },
    );
    if (pending[0])
      return problem(res, 409, 'TARGET_BUSY', 'Un retour arrière est déjà en cours.', {
        operation_id: pending[0].id,
      });
    const rollbackId = randomUUID();
    const target = cascade.operation;
    await sequelize.query(
      `INSERT INTO operations (id,type,cible_type,cible_id,parametres,etat_precedent,etapes,statut,erreur,auteur_id,operation_parente_id,cle_idempotence,debut)
       VALUES (:id,'annuler',:targetType,:targetId,:params,NULL,JSON_ARRAY(),'en_attente',NULL,:author,:parent,:key,NOW(3))`,
      {
        replacements: {
          id: rollbackId,
          targetType: target.cible_type,
          targetId: target.cible_id,
          params: JSON.stringify({
            operation_id: target.id,
            cascade: parsed.data.cascade,
            steps: steps.map((op) => op.id),
          }),
          author: req.user?.id,
          parent: target.id,
          key,
        },
      },
    );
    await publishOperation(rollbackId, {
      type: 'annuler',
      targetType: target.cible_type,
      targetId: target.cible_id,
      user: req.user as User,
    });
    return res
      .status(202)
      .setHeader('Location', `/api/v1/operations/${rollbackId}`)
      .json({ operation_id: rollbackId, status: 'en_attente', etapes: steps.length });
  });
}
