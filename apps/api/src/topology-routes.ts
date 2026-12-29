import { randomBytes, randomUUID } from 'node:crypto';
import type { Request, Response, Router } from 'express';
import { QueryTypes } from 'sequelize';
import {
  attachMachineSchema,
  createLinkSchema,
  createSwitchSchema,
  positionsSchema,
  updateMachineSchema,
} from '@sdn/shared';
import { appendAudit } from './audit.js';
import { nextDpid } from './allocation.js';
import { uniqueViolation } from './db-errors.js';
import { config } from './config.js';
import { sequelize, type User } from './db.js';
import { ACTIVE_STATUSES } from './operation-states.js';
import { checkNewLink } from './topology-rules.js';
import { digest } from './ratelimit.js';
import type { Redis } from 'ioredis';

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
  redis: Redis;
};
const ACTIVE = ACTIVE_STATUSES.map((status) => `'${status}'`).join(',');
export const consoleTicketKey = (ticket: string): string => `sdn:console:${digest(ticket)}`;

export function registerTopologyRoutes(api: Router, deps: Deps): void {
  const { problem, selectRows, queueOperation, validIdempotency, redis } = deps;
  const busy = async (type: string, ids: string[]): Promise<string | undefined> =>
    (
      await selectRows<{ id: string }>(
        `SELECT id FROM operations WHERE cible_type=:type AND cible_id IN (:ids) AND statut IN (${ACTIVE}) LIMIT 1`,
        { type, ids },
      )
    )[0]?.id;
  const accepted = (
    res: Response,
    operationId: string,
    extra: Record<string, unknown> = {},
  ): Response =>
    res
      .status(202)
      .setHeader('Location', `/api/v1/operations/${operationId}`)
      .json({ operation_id: operationId, status: 'en_attente', ...extra });
  const keyOrFail = (req: Request, res: Response): string | undefined => {
    const key = validIdempotency(req);
    if (!key)
      problem(
        res,
        422,
        'VALIDATION_FAILED',
        'L’en-tête Idempotency-Key est requis (8 à 80 caractères).',
      );
    return key;
  };
  const id = (req: Request): string => String(req.params.id);

  // --- Switchs ---
  api.get('/topology/switches', async (_req, res) => {
    const items = await selectRows(
      'SELECT id,hote_id,nom,dpid,etat,statut_sync,ui_position FROM switches WHERE supprime_le IS NULL ORDER BY nom',
    );
    res.json({ items, total: items.length });
  });
  api.post('/topology/switches', async (req, res) => {
    const parsed = createSwitchSchema.safeParse(req.body);
    if (!parsed.success)
      return problem(res, 422, 'VALIDATION_FAILED', 'Les paramètres du switch sont invalides.', {
        violations: parsed.error.issues,
      });
    const key = keyOrFail(req, res);
    if (!key) return;
    const [host] = await selectRows<{ id: string }>(
      'SELECT id FROM hotes WHERE id=:id AND supprime_le IS NULL',
      { id: parsed.data.hote_id },
    );
    if (!host) return problem(res, 404, 'NOT_FOUND', 'Hôte introuvable.');
    const [count] = await selectRows<{ total: number }>(
      'SELECT COUNT(*) AS total FROM switches WHERE hote_id=:host AND supprime_le IS NULL',
      { host: host.id },
    );
    if ((count?.total ?? 0) >= config.MAX_SWITCHES_PER_HOST)
      return problem(
        res,
        409,
        'QUOTA_EXCEEDED',
        `La limite de ${config.MAX_SWITCHES_PER_HOST} switchs par hôte est atteinte.`,
      );
    const switchId = randomUUID();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const dpid = nextDpid(
        (await selectRows<{ dpid: string }>('SELECT dpid FROM switches')).map((row) => row.dpid),
      );
      try {
        await sequelize.query(
          "INSERT INTO switches (id,hote_id,nom,dpid,controleur,etat,statut_sync) VALUES (:id,:host,:nom,:dpid,'tcp:controller:6653','deconnecte','a_appliquer')",
          { replacements: { id: switchId, host: host.id, nom: parsed.data.nom, dpid } },
        );
        break;
      } catch (error) {
        const key = uniqueViolation(error) ?? '';
        if (key.includes('uq_switch_actif_nom'))
          return problem(
            res,
            409,
            'NAME_ALREADY_USED',
            'Ce nom de switch est déjà utilisé sur cet hôte.',
          );
        if (key.includes('dpid') && attempt < 4) continue;
        throw error;
      }
    }
    const result = await queueOperation({
      type: 'creer_switch',
      targetType: 'switches',
      targetId: switchId,
      user: req.user as User,
      params: { nom: parsed.data.nom },
      idempotencyKey: key,
    });
    return accepted(res, result.id, { switch_id: switchId });
  });
  api.delete('/topology/switches/:id', async (req, res) => {
    const key = keyOrFail(req, res);
    if (!key) return;
    const [sw] = await selectRows<{ id: string; nom: string; dpid: string }>(
      'SELECT id,nom,dpid FROM switches WHERE id=:id AND supprime_le IS NULL',
      { id: id(req) },
    );
    if (!sw) return problem(res, 404, 'NOT_FOUND', 'Switch introuvable.');
    const [machines] = await selectRows<{ total: number }>(
      'SELECT COUNT(*) AS total FROM machines WHERE switch_id=:id AND supprime_le IS NULL',
      { id: sw.id },
    );
    const [links] = await selectRows<{ total: number }>(
      'SELECT COUNT(*) AS total FROM liens WHERE supprime_le IS NULL AND (extremite_a_id=:id OR extremite_b_id=:id)',
      { id: sw.id },
    );
    const [flows] = await selectRows<{ total: number }>(
      "SELECT COUNT(*) AS total FROM regles_flux WHERE switch_id=:id AND etat<>'supprime'",
      { id: sw.id },
    );
    if (machines?.total || links?.total || flows?.total)
      return problem(
        res,
        409,
        'SWITCH_NOT_EMPTY',
        'Ce switch est encore utilisé : retirez ses machines, ses liens et ses règles avant de le supprimer.',
        { machines: machines?.total ?? 0, liens: links?.total ?? 0, regles: flows?.total ?? 0 },
      );
    const active = await busy('switches', [sw.id]);
    if (active)
      return problem(res, 409, 'TARGET_BUSY', 'Une opération est déjà en cours sur ce switch.', {
        operation_id: active,
      });
    const result = await queueOperation({
      type: 'supprimer_switch',
      targetType: 'switches',
      targetId: sw.id,
      user: req.user as User,
      params: {},
      snapshot: { nom: sw.nom, dpid: sw.dpid },
      idempotencyKey: key,
    });
    return accepted(res, result.id);
  });

  // --- Liens ---
  api.get('/topology/links', async (_req, res) => {
    const items = await selectRows(
      'SELECT id,type,extremite_a_type,extremite_a_id,extremite_b_type,extremite_b_id,etat,debit_max_mbps,statut_sync FROM liens WHERE supprime_le IS NULL ORDER BY cree_le',
    );
    res.json({ items, total: items.length });
  });
  api.post('/topology/links', async (req, res) => {
    const parsed = createLinkSchema.safeParse(req.body);
    if (!parsed.success)
      return problem(res, 422, 'VALIDATION_FAILED', 'Les extrémités du lien sont invalides.', {
        violations: parsed.error.issues,
      });
    const key = keyOrFail(req, res);
    if (!key) return;
    const switches = await selectRows<{ id: string; hote_id: string }>(
      'SELECT id,hote_id FROM switches WHERE id IN (:ids) AND supprime_le IS NULL',
      { ids: [parsed.data.a_id, parsed.data.b_id] },
    );
    if (switches.length !== 2)
      return problem(res, 404, 'NOT_FOUND', 'Un des deux switchs est introuvable.');
    if (switches[0]!.hote_id !== switches[1]!.hote_id)
      return problem(
        res,
        422,
        'VALIDATION_FAILED',
        'Les deux switchs doivent être sur le même hôte.',
      );
    const edges = (
      await selectRows<{ extremite_a_id: string; extremite_b_id: string }>(
        "SELECT extremite_a_id,extremite_b_id FROM liens WHERE supprime_le IS NULL AND type='switch_switch'",
      )
    ).map((row) => ({ a: row.extremite_a_id, b: row.extremite_b_id }));
    const check = checkNewLink(edges, parsed.data.a_id, parsed.data.b_id);
    if (!check.ok) return problem(res, 409, check.code, check.detail);
    const active = await busy('switches', [parsed.data.a_id, parsed.data.b_id]);
    if (active)
      return problem(
        res,
        409,
        'TARGET_BUSY',
        'Une opération est déjà en cours sur un des deux switchs.',
        { operation_id: active },
      );
    const linkId = randomUUID();
    await sequelize.query(
      "INSERT INTO liens (id,type,extremite_a_type,extremite_a_id,extremite_b_type,extremite_b_id,etat,debit_max_mbps,statut_sync) VALUES (:id,'switch_switch','switch',:a,'switch',:b,'actif',:rate,'a_appliquer')",
      {
        replacements: {
          id: linkId,
          a: parsed.data.a_id,
          b: parsed.data.b_id,
          rate: parsed.data.debit_max_mbps ?? null,
        },
      },
    );
    const result = await queueOperation({
      type: 'creer_lien',
      targetType: 'liens',
      targetId: linkId,
      user: req.user as User,
      params: { a_id: parsed.data.a_id, b_id: parsed.data.b_id },
      idempotencyKey: key,
    });
    return accepted(res, result.id, { lien_id: linkId });
  });
  api.delete('/topology/links/:id', async (req, res) => {
    const key = keyOrFail(req, res);
    if (!key) return;
    const [link] = await selectRows<{ id: string; extremite_a_id: string; extremite_b_id: string }>(
      'SELECT id,extremite_a_id,extremite_b_id FROM liens WHERE id=:id AND supprime_le IS NULL',
      { id: id(req) },
    );
    if (!link) return problem(res, 404, 'NOT_FOUND', 'Lien introuvable.');
    const active =
      (await busy('liens', [link.id])) ??
      (await busy('switches', [link.extremite_a_id, link.extremite_b_id]));
    if (active)
      return problem(
        res,
        409,
        'TARGET_BUSY',
        'Une opération est déjà en cours sur ce lien ou ses switchs.',
        { operation_id: active },
      );
    const result = await queueOperation({
      type: 'supprimer_lien',
      targetType: 'liens',
      targetId: link.id,
      user: req.user as User,
      params: {},
      snapshot: { a_id: link.extremite_a_id, b_id: link.extremite_b_id },
      idempotencyKey: key,
    });
    return accepted(res, result.id);
  });

  // --- Machines : suppression, modification, rattachement ---
  const machineGuard = async (
    req: Request,
    res: Response,
  ): Promise<
    | {
        id: string;
        etat: string;
        switch_id: string | null;
        vcpu: number;
        memoire_mo: number;
        disque_go: number;
      }
    | undefined
  > => {
    const [machine] = await selectRows<{
      id: string;
      etat: string;
      switch_id: string | null;
      vcpu: number;
      memoire_mo: number;
      disque_go: number;
    }>(
      'SELECT id,etat,switch_id,vcpu,memoire_mo,disque_go FROM machines WHERE id=:id AND supprime_le IS NULL',
      { id: id(req) },
    );
    if (!machine) {
      problem(res, 404, 'NOT_FOUND', 'Machine introuvable.');
      return undefined;
    }
    const active = await busy('machines', [machine.id]);
    if (active) {
      problem(res, 409, 'TARGET_BUSY', 'Une opération est déjà en cours sur cette machine.', {
        operation_id: active,
      });
      return undefined;
    }
    return machine;
  };
  api.delete('/topology/machines/:id', async (req, res) => {
    const key = keyOrFail(req, res);
    if (!key) return;
    const machine = await machineGuard(req, res);
    if (!machine) return;
    const result = await queueOperation({
      type: 'supprimer_machine',
      targetType: 'machines',
      targetId: machine.id,
      user: req.user as User,
      params: { etat_avant: machine.etat },
      snapshot: machine,
      idempotencyKey: key,
    });
    return accepted(res, result.id);
  });
  api.patch('/topology/machines/:id', async (req, res) => {
    const parsed = updateMachineSchema.safeParse(req.body);
    if (!parsed.success)
      return problem(res, 422, 'VALIDATION_FAILED', 'Les ressources demandées sont invalides.', {
        violations: parsed.error.issues,
      });
    const key = keyOrFail(req, res);
    if (!key) return;
    const machine = await machineGuard(req, res);
    if (!machine) return;
    if (machine.etat === 'demarree')
      return problem(
        res,
        409,
        'MACHINE_RUNNING',
        'Arrêtez la machine avant de modifier ses ressources.',
      );
    const result = await queueOperation({
      type: 'modifier_machine',
      targetType: 'machines',
      targetId: machine.id,
      user: req.user as User,
      params: {
        action: 'ressources',
        ...parsed.data,
        avant: { vcpu: machine.vcpu, memoire_mo: machine.memoire_mo, disque_go: machine.disque_go },
      },
      snapshot: machine,
      idempotencyKey: key,
    });
    return accepted(res, result.id);
  });
  api.post('/topology/machines/:id/attach', async (req, res) => {
    const parsed = attachMachineSchema.safeParse(req.body);
    if (!parsed.success)
      return problem(res, 422, 'VALIDATION_FAILED', 'Le switch cible est invalide.', {
        violations: parsed.error.issues,
      });
    const key = keyOrFail(req, res);
    if (!key) return;
    const machine = await machineGuard(req, res);
    if (!machine) return;
    if (machine.etat === 'demarree')
      return problem(
        res,
        409,
        'MACHINE_RUNNING',
        'Arrêtez la machine avant de la rattacher à un autre switch.',
      );
    if (machine.switch_id === parsed.data.switch_id)
      return problem(res, 409, 'ALREADY_ATTACHED', 'La machine est déjà rattachée à ce switch.');
    const [target] = await selectRows<{ id: string; hote_id: string }>(
      'SELECT id,hote_id FROM switches WHERE id=:id AND supprime_le IS NULL',
      { id: parsed.data.switch_id },
    );
    if (!target) return problem(res, 404, 'NOT_FOUND', 'Switch introuvable.');
    const activeSwitch = await busy('switches', [target.id]);
    if (activeSwitch)
      return problem(res, 409, 'TARGET_BUSY', 'Une opération est déjà en cours sur ce switch.', {
        operation_id: activeSwitch,
      });
    const result = await queueOperation({
      type: 'modifier_machine',
      targetType: 'machines',
      targetId: machine.id,
      user: req.user as User,
      params: {
        action: 'rattacher',
        switch_id: target.id,
        avant: { switch_id: machine.switch_id },
      },
      snapshot: machine,
      idempotencyKey: key,
    });
    return accepted(res, result.id);
  });

  // --- Positions (état d'interface, enregistré immédiatement) ---
  api.put('/topology/positions', async (req, res) => {
    const parsed = positionsSchema.safeParse(req.body);
    if (!parsed.success)
      return problem(res, 422, 'VALIDATION_FAILED', 'Les positions sont invalides.', {
        violations: parsed.error.issues,
      });
    let updated = 0;
    for (const item of parsed.data.items) {
      const table = item.type === 'switch' ? 'switches' : 'machines';
      const [, meta] = (await sequelize.query(
        `UPDATE ${table} SET ui_position=:pos WHERE id=:id AND supprime_le IS NULL`,
        {
          replacements: {
            pos: JSON.stringify({ x: Math.round(item.x), y: Math.round(item.y) }),
            id: item.id,
          },
          type: QueryTypes.UPDATE,
        },
      )) as unknown as [unknown, number];
      updated += Number(meta) || 0;
    }
    await appendAudit({
      authorId: req.user?.id ?? null,
      authorEmail: req.user?.email ?? '',
      action: 'topologie.positions',
      targetType: 'topologie',
      targetId: 'positions',
      after: { elements: parsed.data.items.length },
      ip: req.ip ?? '',
      userAgent: req.get('user-agent') ?? '',
    });
    return res.json({ mis_a_jour: updated });
  });

  // --- Console ---
  api.post('/topology/machines/:id/console', async (req, res) => {
    const [machine] = await selectRows<{ id: string; nom: string; etat: string }>(
      'SELECT id,nom,etat FROM machines WHERE id=:id AND supprime_le IS NULL',
      { id: id(req) },
    );
    if (!machine) return problem(res, 404, 'NOT_FOUND', 'Machine introuvable.');
    if (machine.etat !== 'demarree')
      return problem(
        res,
        409,
        'MACHINE_NOT_RUNNING',
        'Démarrez la machine pour ouvrir sa console.',
      );
    await appendAudit({
      authorId: req.user?.id ?? null,
      authorEmail: req.user?.email ?? '',
      action: 'machine.console',
      targetType: 'machines',
      targetId: machine.id,
      after: { mode: config.INFRA_MODE },
      ip: req.ip ?? '',
      userAgent: req.get('user-agent') ?? '',
    });
    if (config.INFRA_MODE === 'simulated') {
      return res.json({
        mode: 'simulee',
        machine: machine.nom,
        message:
          'Console factice : l’infrastructure est simulée, aucun écran graphique réel n’existe pour cette machine.',
        lignes: [
          `${machine.nom} login: (session simulée)`,
          'Les commandes ne sont pas exécutées en mode simulé.',
          'Passez en mode réel (INFRA_MODE=real) pour une console VNC.',
        ],
      });
    }
    const ticket = randomBytes(32).toString('base64url');
    await redis.set(
      consoleTicketKey(ticket),
      JSON.stringify({ user: req.user?.id, machine: machine.id }),
      'EX',
      config.CONSOLE_TICKET_TTL_SEC,
    );
    return res.json({
      mode: 'vnc',
      ticket,
      expire_dans_s: config.CONSOLE_TICKET_TTL_SEC,
      ws_path: '/ws/console',
    });
  });
}
