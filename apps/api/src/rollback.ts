import { sequelize } from './db.js';
import { ACTIVE_STATUSES } from './operation-states.js';
import { RefusedError, jsonObject, rows } from './infra-helpers.js';

/**
 * Retour arrière (CU7). Chaque opération appliquée peut être annulée à partir de ses paramètres et de son état précédent.
 * Une opération dont d'autres opérations (plus récentes, encore appliquées) dépendent ne s'annule qu'en cascade :
 * les dépendantes sont annulées d'abord, de la plus récente à la plus ancienne.
 */
export type OpRow = {
  id: string;
  type: string;
  cible_type: string;
  cible_id: string;
  parametres: unknown;
  etat_precedent: unknown;
  statut: string;
  annulee_par_id: string | null;
  cree_le: string | Date;
  auteur_id?: string;
};
export const ROLLBACKABLE = [
  'creer_switch',
  'supprimer_switch',
  'creer_lien',
  'supprimer_lien',
  'creer_machine',
  'supprimer_machine',
  'modifier_machine',
  'demarrer_machine',
  'arreter_machine',
  'appliquer_regle',
  'supprimer_regle',
  'appliquer_modele',
  'retirer_modele',
] as const;
export const isRollbackable = (type: string): boolean =>
  (ROLLBACKABLE as readonly string[]).includes(type);
const obj = (value: unknown): Record<string, unknown> =>
  (jsonObject(value as Record<string, unknown> | string | null) ?? {}) as Record<string, unknown>;
const str = (value: unknown): string[] => (typeof value === 'string' && value ? [value] : []);

const actionLabel: Record<string, string> = {
  creer_switch: 'Supprimer le switch créé',
  supprimer_switch: 'Recréer le switch supprimé',
  creer_lien: 'Supprimer le lien créé',
  supprimer_lien: 'Rétablir le lien supprimé',
  creer_machine: 'Supprimer la machine créée',
  supprimer_machine: 'Restaurer la machine supprimée',
  modifier_machine: 'Rétablir les valeurs précédentes de la machine',
  demarrer_machine: 'Arrêter la machine démarrée',
  arreter_machine: 'Redémarrer la machine arrêtée',
  appliquer_regle: 'Retirer la règle du switch (elle redevient un brouillon)',
  supprimer_regle: 'Réappliquer la règle supprimée',
  appliquer_modele: 'Retirer le modèle appliqué (règles et meters)',
  retirer_modele: 'Réappliquer le modèle retiré',
};
export const describeRollback = (op: Pick<OpRow, 'type'>): string =>
  actionLabel[op.type] ?? 'Non annulable';

/** Éléments sur lesquels l'opération agit (own) et éléments qu'elle suppose exister (uses). */
async function footprint(op: OpRow): Promise<{ own: Set<string>; uses: Set<string> }> {
  const p = obj(op.parametres);
  const before = obj(op.etat_precedent);
  const own = new Set<string>();
  const uses = new Set<string>();
  const add = (set: Set<string>, kind: string, ids: string[]): void => {
    for (const id of ids) set.add(`${kind}:${id}`);
  };
  switch (op.type) {
    case 'creer_switch':
    case 'supprimer_switch':
      add(own, 's', [op.cible_id]);
      break;
    case 'creer_lien':
    case 'supprimer_lien':
      add(own, 'l', [op.cible_id]);
      add(uses, 's', [...str(p.a_id), ...str(p.b_id), ...str(before.a_id), ...str(before.b_id)]);
      break;
    case 'creer_machine':
      add(own, 'm', [op.cible_id]);
      add(uses, 's', str(p.switch_id));
      break;
    case 'modifier_machine':
      add(own, 'm', [op.cible_id]);
      add(uses, 's', [...str(p.switch_id), ...str(obj(p.avant).switch_id)]);
      break;
    case 'supprimer_machine':
    case 'demarrer_machine':
    case 'arreter_machine':
      add(own, 'm', [op.cible_id]);
      break;
    case 'appliquer_regle':
    case 'supprimer_regle':
      add(own, 'r', [op.cible_id]);
      add(uses, 's', str(p.switch_id));
      break;
    case 'appliquer_modele':
    case 'retirer_modele': {
      add(own, 'p', [op.cible_id]);
      add(uses, 'm', Array.isArray(p.machine_ids) ? p.machine_ids.map(String) : []);
      const switches = await rows<{ switch_id: string }>(
        'SELECT DISTINCT switch_id FROM regles_flux WHERE instance_politique_id=:id',
        { id: op.cible_id },
      );
      add(
        uses,
        's',
        switches.map((row) => row.switch_id),
      );
      break;
    }
    default:
      break;
  }
  return { own, uses };
}
const intersects = (a: Set<string>, b: Set<string>): boolean => {
  for (const item of a) if (b.has(item)) return true;
  return false;
};

export type Cascade = { operation: OpRow; dependantes: OpRow[]; busy?: string };
/** Opérations à annuler pour annuler `op` : fermeture transitive des opérations plus récentes qui en dépendent. */
export async function cascadeOf(op: OpRow): Promise<Cascade> {
  if (!isRollbackable(op.type)) throw new RefusedError('OPERATION_NOT_ROLLBACKABLE');
  if (op.statut !== 'appliquee') throw new RefusedError('OPERATION_NOT_APPLIED');
  if (op.annulee_par_id) throw new RefusedError('ALREADY_ROLLED_BACK');
  const stamp = (value: unknown): number => new Date(value as string | Date).getTime();
  const since = stamp(op.cree_le);
  const candidates = await rows<OpRow>(
    "SELECT * FROM operations WHERE DATE(cree_le)>=DATE(:since) AND id<>:id AND type<>'reconcilier' AND type<>'annuler' ORDER BY cree_le,id",
    { since: op.cree_le, id: op.id },
  );
  const later = candidates.filter(
    (item) => stamp(item.cree_le) > since || (stamp(item.cree_le) === since && item.id > op.id),
  );
  const known = new Map<string, { op: OpRow; fp: Awaited<ReturnType<typeof footprint>> }>();
  for (const candidate of later)
    known.set(candidate.id, { op: candidate, fp: await footprint(candidate) });
  const selected: OpRow[] = [op];
  const fps = [await footprint(op)];
  const dependantes: OpRow[] = [];
  let busy: string | undefined;
  let grew = true;
  while (grew) {
    grew = false;
    for (const { op: candidate, fp } of known.values()) {
      if (selected.some((item) => item.id === candidate.id)) continue;
      if (!fps.some((base) => intersects(fp.own, base.own) || intersects(fp.uses, base.own)))
        continue;
      if ((ACTIVE_STATUSES as readonly string[]).includes(candidate.statut)) {
        busy = candidate.id;
        continue;
      }
      if (candidate.statut !== 'appliquee' || candidate.annulee_par_id) continue;
      if (!isRollbackable(candidate.type)) throw new RefusedError('OPERATION_NOT_ROLLBACKABLE');
      selected.push(candidate);
      fps.push(fp);
      dependantes.push(candidate);
      grew = true;
    }
  }
  dependantes.sort(
    (a, b) => String(b.cree_le).localeCompare(String(a.cree_le)) || b.id.localeCompare(a.id),
  );
  return { operation: op, dependantes, ...(busy ? { busy } : {}) };
}
/** Ordre d'exécution : dépendantes de la plus récente à la plus ancienne, puis l'opération visée. */
export const stepsOf = (cascade: Cascade): OpRow[] => [...cascade.dependantes, cascade.operation];

export async function loadOp(id: string): Promise<OpRow | undefined> {
  return (await rows<OpRow>('SELECT * FROM operations WHERE id=:id LIMIT 1', { id }))[0];
}
export async function markRolledBack(id: string, by: string): Promise<void> {
  await sequelize.query(
    'UPDATE operations SET annulee_par_id=:by, modifie_le=NOW(3) WHERE id=:id',
    { replacements: { id, by } },
  );
}
