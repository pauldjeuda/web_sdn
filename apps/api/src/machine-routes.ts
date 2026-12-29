import { randomUUID } from 'node:crypto';
import type { Request, Response, Router } from 'express';
import { QueryTypes } from 'sequelize';
import { createMachineSchema } from '@sdn/shared';
import { config } from './config.js';
import { pickFreeIp, pickFreeMac } from './allocation.js';
import { uniqueViolation } from './db-errors.js';
import { sequelize, type User } from './db.js';
import type { Problem, SelectRows } from './route-types.js';

type Deps = {
  problem: Problem;
  selectRows: SelectRows;
  validIdempotency: (req: Request) => string | undefined;
  activeOperationOnMachines: (ids: string[]) => Promise<string | undefined>;
  queueOperation: (input: {
    type: string;
    targetType: string;
    targetId: string;
    user: User;
    params: Record<string, unknown>;
    snapshot?: unknown;
    idempotencyKey: string;
  }) => Promise<{ id: string; duplicate: boolean }>;
  publishOperation: (
    id: string,
    input: { type: string; targetType: string; targetId: string; user: User },
  ) => Promise<void>;
};

type DbMachine = { id: string; etat: string };
export function registerMachineRoutes(api: Router, deps: Deps): void {
  const {
    problem,
    selectRows,
    validIdempotency,
    activeOperationOnMachines,
    queueOperation,
    publishOperation,
  } = deps;
  api.get('/topology/machines', async (_req, res) => {
    const items = await selectRows<DbMachine>(
      'SELECT m.*,s.nom AS switch_nom,s.dpid FROM machines m LEFT JOIN switches s ON s.id=m.switch_id WHERE m.supprime_le IS NULL ORDER BY m.nom',
    );
    res.json({ items, total: items.length });
  });
  api.post('/topology/machines', async (req, res) => {
    const parsed = createMachineSchema.safeParse(req.body);
    if (!parsed.success)
      return problem(
        res,
        422,
        'VALIDATION_FAILED',
        'Les paramètres de la machine sont invalides.',
        { violations: parsed.error.issues },
      );
    const key = validIdempotency(req);
    if (!key)
      return problem(
        res,
        422,
        'VALIDATION_FAILED',
        'L’en-tête Idempotency-Key est requis (8 à 80 caractères).',
      );
    const existing = await selectRows<{ id: string }>(
      'SELECT id FROM operations WHERE auteur_id=:author AND cle_idempotence=:key LIMIT 1',
      { author: req.user?.id, key },
    );
    if (existing[0])
      return res
        .status(202)
        .setHeader('Location', `/api/v1/operations/${existing[0].id}`)
        .json({ operation_id: existing[0].id, status: 'en_attente', duplicate: true });
    const input = parsed.data;
    const id = randomUUID();
    let mac = '';
    const operationId = randomUUID();
    let machineIp = '';
    try {
      await sequelize.transaction(async (transaction) => {
        const [host] = await sequelize.query<{ id: string }>(
          'SELECT id FROM hotes WHERE id=:id AND supprime_le IS NULL LIMIT 1 FOR UPDATE',
          { replacements: { id: input.hote_id }, type: QueryTypes.SELECT, transaction },
        );
        const [sw] = await sequelize.query<{ id: string; hote_id: string }>(
          'SELECT id,hote_id FROM switches WHERE id=:id AND supprime_le IS NULL LIMIT 1',
          { replacements: { id: input.switch_id }, type: QueryTypes.SELECT, transaction },
        );
        if (!host || !sw || sw.hote_id !== host.id) throw new Error('HOST_OR_SWITCH_NOT_FOUND');
        const [count] = await sequelize.query<{ total: number }>(
          'SELECT COUNT(*) AS total FROM machines WHERE hote_id=:host AND supprime_le IS NULL',
          { replacements: { host: input.hote_id }, type: QueryTypes.SELECT, transaction },
        );
        if ((count?.total ?? 0) >= config.MAX_MACHINES_PER_HOST) throw new Error('QUOTA_EXCEEDED');
        // Le verrou de ligne sur l'hôte (premier SELECT ci-dessus, FOR UPDATE) sérialise les attributions : le cliché de lecture n'est pris qu'après l'obtention du verrou.
        const addresses = await sequelize.query<{ adresse_ip: string | null }>(
          'SELECT adresse_ip FROM machines WHERE hote_id=:host AND supprime_le IS NULL',
          { replacements: { host: input.hote_id }, type: QueryTypes.SELECT, transaction },
        );
        const freeIp = pickFreeIp(addresses.map((item) => item.adresse_ip));
        if (!freeIp) throw new Error('QUOTA_EXCEEDED');
        machineIp = freeIp;
        const macs = await sequelize.query<{ adresse_mac: string }>(
          'SELECT adresse_mac FROM machines',
          { type: QueryTypes.SELECT, transaction },
        );
        mac = pickFreeMac(new Set(macs.map((item) => item.adresse_mac)));
        await sequelize.query(
          `INSERT INTO machines (id,hote_id,switch_id,nom,etat,vcpu,memoire_mo,disque_go,image,adresse_mac,adresse_ip,port_ovs,statut_sync)
         VALUES (:id,:host,:switch,:name,'creee',:vcpu,:memory,:disk,:image,:mac,:ip,:port,'a_appliquer')`,
          {
            replacements: {
              id,
              host: input.hote_id,
              switch: input.switch_id,
              name: input.nom,
              vcpu: input.vcpu,
              memory: input.memoire_mo,
              disk: input.disque_go,
              image: input.image,
              mac,
              ip: machineIp,
              port: `v-${input.nom}`,
            },
            transaction,
          },
        );
        await sequelize.query(
          `INSERT INTO operations (id,type,cible_type,cible_id,parametres,etat_precedent,etapes,statut,erreur,auteur_id,cle_idempotence,debut)
         VALUES (:id,'creer_machine','machines',:target,:params,NULL,JSON_ARRAY(),'en_attente',NULL,:author,:key,NOW(3))`,
          {
            replacements: {
              id: operationId,
              target: id,
              params: JSON.stringify({ demarrer: true, switch_id: input.switch_id }),
              author: req.user?.id,
              key,
            },
            transaction,
          },
        );
      });
    } catch (error) {
      if (error instanceof Error && error.message === 'QUOTA_EXCEEDED')
        return problem(
          res,
          409,
          'QUOTA_EXCEEDED',
          `La limite de ${config.MAX_MACHINES_PER_HOST} machines par hôte est atteinte.`,
        );
      if (error instanceof Error && error.message === 'HOST_OR_SWITCH_NOT_FOUND')
        return problem(
          res,
          422,
          'VALIDATION_FAILED',
          'Choisissez un hôte et un switch existants sur le même hôte.',
        );
      const unique = uniqueViolation(error) ?? '';
      if (unique.includes('uq_machine_actif_ip') || unique.includes('adresse_mac'))
        return problem(
          res,
          409,
          'TARGET_BUSY',
          'Une autre création a réservé la même adresse ; réessayez.',
        );
      if (unique.includes('uq_machine_actif_nom'))
        return problem(
          res,
          409,
          'NAME_ALREADY_USED',
          'Ce nom de machine est déjà utilisé sur cet hôte.',
        );
      throw error;
    }
    const operationInput = {
      type: 'creer_machine',
      targetType: 'machines',
      targetId: id,
      user: req.user as User,
    };
    await publishOperation(operationId, operationInput);
    await sequelize.query("UPDATE machines SET statut_sync='a_appliquer' WHERE id=:id", {
      replacements: { id },
    });
    return res
      .status(202)
      .setHeader('Location', `/api/v1/operations/${operationId}`)
      .json({ operation_id: operationId, machine_id: id, status: 'en_attente' });
  });
  for (const [verb, path, opType] of [
    ['start', '/start', 'demarrer_machine'],
    ['stop', '/stop', 'arreter_machine'],
  ] as const) {
    api.post(`/topology/machines/:id${path}`, async (req, res) => {
      const key = validIdempotency(req);
      if (!key)
        return problem(res, 422, 'VALIDATION_FAILED', 'L’en-tête Idempotency-Key est requis.');
      const machineId = typeof req.params.id === 'string' ? req.params.id : '';
      const machine = await selectRows<DbMachine>(
        'SELECT * FROM machines WHERE id=:id AND supprime_le IS NULL LIMIT 1',
        { id: machineId },
      );
      if (!machine[0]) return problem(res, 404, 'NOT_FOUND', 'Machine introuvable.');
      const duplicate = await selectRows<{ id: string }>(
        'SELECT id FROM operations WHERE auteur_id=:author AND cle_idempotence=:key LIMIT 1',
        { author: req.user?.id, key },
      );
      if (duplicate[0])
        return res
          .status(202)
          .setHeader('Location', `/api/v1/operations/${duplicate[0].id}`)
          .json({ operation_id: duplicate[0].id, status: 'en_attente', duplicate: true });
      const busy = await activeOperationOnMachines([machineId]);
      if (busy)
        return problem(
          res,
          409,
          'TARGET_BUSY',
          'Une opération est déjà en cours sur cette machine.',
          { operation_id: busy },
        );
      const result = await queueOperation({
        type: opType,
        targetType: 'machines',
        targetId: machineId,
        user: req.user as User,
        params: {},
        snapshot: { etat: machine[0].etat },
        idempotencyKey: key,
      });
      return res.status(202).setHeader('Location', `/api/v1/operations/${result.id}`).json({
        operation_id: result.id,
        status: 'en_attente',
        duplicate: result.duplicate,
        action: verb,
      });
    });
  }
}
