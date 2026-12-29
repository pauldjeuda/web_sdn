import { sequelize } from './db.js';
import { RefusedError, jsonObject, rows } from './infra-helpers.js';
import type { OpRow } from './rollback.js';

/**
 * Opération inverse d'une opération appliquée. Elle réutilise les validations, applications et vérifications existantes
 * (RG3) : l'annulation est donc contrôlée et vérifiée comme n'importe quelle opération.
 * `prepare` rétablit d'abord la ligne en base (les suppressions sont logiques) et renvoie la façon de la défaire si l'annulation échoue.
 */
export type Virtual = {
  type: string;
  cible_type: string;
  cible_id: string;
  parametres: Record<string, unknown>;
};
export type Inverse = { virtual: Virtual; prepare?: () => Promise<() => Promise<void>> };
const obj = (value: unknown): Record<string, unknown> =>
  (jsonObject(value as Record<string, unknown> | string | null) ?? {}) as Record<string, unknown>;
const exec = async (sql: string, replacements: Record<string, unknown>): Promise<void> => {
  await sequelize.query(sql, { replacements });
};

async function conflict(
  sql: string,
  replacements: Record<string, unknown>,
  code: string,
): Promise<void> {
  if ((await rows(sql, replacements)).length) throw new RefusedError(code);
}
const restoreSwitch = (id: string) => async (): Promise<() => Promise<void>> => {
  const [row] = await rows<{ hote_id: string; nom: string; supprime_le: string | null }>(
    'SELECT hote_id,nom,supprime_le FROM switches WHERE id=:id',
    { id },
  );
  if (!row) throw new RefusedError('SWITCH_NOT_FOUND');
  await conflict(
    'SELECT id FROM switches WHERE hote_id=:host AND nom=:nom AND supprime_le IS NULL AND id<>:id',
    { host: row.hote_id, nom: row.nom, id },
    'ROLLBACK_NAME_TAKEN',
  );
  await exec(
    "UPDATE switches SET supprime_le=NULL, etat='deconnecte', statut_sync='a_appliquer', modifie_le=NOW(3) WHERE id=:id",
    { id },
  );
  return async () => {
    await exec('UPDATE switches SET supprime_le=NOW(3), modifie_le=NOW(3) WHERE id=:id', { id });
  };
};
const restoreLink =
  (id: string, a: string, b: string) => async (): Promise<() => Promise<void>> => {
    for (const end of [a, b])
      await conflict(
        'SELECT 1 AS x WHERE NOT EXISTS (SELECT id FROM switches WHERE id=:id AND supprime_le IS NULL)',
        { id: end },
        'SWITCH_NOT_FOUND',
      );
    await exec(
      "UPDATE liens SET supprime_le=NULL, etat='en_panne', statut_sync='a_appliquer', modifie_le=NOW(3) WHERE id=:id",
      { id },
    );
    return async () => {
      await exec('UPDATE liens SET supprime_le=NOW(3), modifie_le=NOW(3) WHERE id=:id', { id });
    };
  };
const restoreMachine = (id: string) => async (): Promise<() => Promise<void>> => {
  const [row] = await rows<{ hote_id: string; nom: string; adresse_ip: string | null }>(
    'SELECT hote_id,nom,adresse_ip FROM machines WHERE id=:id',
    { id },
  );
  if (!row) throw new RefusedError('MACHINE_NOT_FOUND');
  await conflict(
    'SELECT id FROM machines WHERE hote_id=:host AND nom=:nom AND supprime_le IS NULL AND id<>:id',
    { host: row.hote_id, nom: row.nom, id },
    'ROLLBACK_NAME_TAKEN',
  );
  if (row.adresse_ip)
    await conflict(
      'SELECT id FROM machines WHERE hote_id=:host AND adresse_ip=:ip AND supprime_le IS NULL AND id<>:id',
      { host: row.hote_id, ip: row.adresse_ip, id },
      'ROLLBACK_ADDRESS_TAKEN',
    );
  await exec(
    "UPDATE machines SET supprime_le=NULL, etat='creee', statut_sync='a_appliquer', modifie_le=NOW(3) WHERE id=:id",
    { id },
  );
  return async () => {
    await exec(
      "UPDATE machines SET supprime_le=NOW(3), etat='arretee', modifie_le=NOW(3) WHERE id=:id",
      { id },
    );
  };
};
const restoreFlows =
  (where: string, replacements: Record<string, unknown>) =>
  async (): Promise<() => Promise<void>> => {
    const found = await rows<{ id: number }>(
      `SELECT id FROM regles_flux WHERE etat='supprime' AND ${where}`,
      replacements,
    );
    if (!found.length) throw new RefusedError('FLOW_NOT_FOUND');
    const ids = found.map((row) => row.id);
    await exec(
      "UPDATE regles_flux SET etat='brouillon', statut_sync='a_appliquer', modifie_le=NOW(3) WHERE id IN (:ids)",
      { ids },
    );
    return async () => {
      await exec("UPDATE regles_flux SET etat='supprime', modifie_le=NOW(3) WHERE id IN (:ids)", {
        ids,
      });
    };
  };

export async function inverseOf(op: OpRow): Promise<Inverse> {
  const p = obj(op.parametres);
  const before = obj(op.etat_precedent);
  const v = (
    type: string,
    cible_type: string,
    parametres: Record<string, unknown> = {},
  ): Virtual => ({ type, cible_type, cible_id: op.cible_id, parametres });
  switch (op.type) {
    case 'creer_switch':
      return { virtual: v('supprimer_switch', 'switches') };
    case 'supprimer_switch':
      return { virtual: v('creer_switch', 'switches'), prepare: restoreSwitch(op.cible_id) };
    case 'creer_lien':
      return { virtual: v('supprimer_lien', 'liens') };
    case 'supprimer_lien':
      return {
        virtual: v('creer_lien', 'liens'),
        prepare: restoreLink(op.cible_id, String(before.a_id), String(before.b_id)),
      };
    case 'creer_machine': {
      const [machine] = await rows<{ etat: string }>(
        'SELECT etat FROM machines WHERE id=:id AND supprime_le IS NULL',
        { id: op.cible_id },
      );
      if (!machine) throw new RefusedError('MACHINE_NOT_FOUND');
      return { virtual: v('supprimer_machine', 'machines', { etat_avant: machine.etat }) };
    }
    case 'supprimer_machine':
      return {
        virtual: v('creer_machine', 'machines', { demarrer: p.etat_avant === 'demarree' }),
        prepare: restoreMachine(op.cible_id),
      };
    case 'demarrer_machine':
      return { virtual: v('arreter_machine', 'machines') };
    case 'arreter_machine':
      return { virtual: v('demarrer_machine', 'machines') };
    case 'modifier_machine': {
      const previous = obj(p.avant);
      if (p.action === 'rattacher') {
        if (typeof previous.switch_id !== 'string')
          throw new RefusedError('ROLLBACK_NO_PREVIOUS_SWITCH');
        return {
          virtual: v('modifier_machine', 'machines', {
            action: 'rattacher',
            switch_id: previous.switch_id,
            avant: { switch_id: p.switch_id },
          }),
        };
      }
      return {
        virtual: v('modifier_machine', 'machines', {
          action: 'ressources',
          vcpu: previous.vcpu,
          memoire_mo: previous.memoire_mo,
          disque_go: previous.disque_go,
          avant: { vcpu: p.vcpu, memoire_mo: p.memoire_mo, disque_go: p.disque_go },
        }),
      };
    }
    case 'appliquer_regle':
      return { virtual: v('defaire_regle', 'regles_flux', p) };
    case 'supprimer_regle':
      return {
        virtual: v('appliquer_regle', 'regles_flux', p),
        prepare: restoreFlows('id=:id', { id: op.cible_id }),
      };
    case 'appliquer_modele':
      return { virtual: v('retirer_modele', 'policies', { ...p, instance_id: op.cible_id }) };
    case 'retirer_modele':
      return {
        virtual: v('appliquer_modele', 'policies', { ...p, instance_id: op.cible_id }),
        prepare: restoreFlows('instance_politique_id=:id', { id: op.cible_id }),
      };
    default:
      throw new RefusedError('OPERATION_NOT_ROLLBACKABLE');
  }
}
