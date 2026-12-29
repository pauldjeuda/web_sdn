import { CATALOG, byId, type ResourceDef } from './catalog.js';

export type State = 'ok' | 'absent' | 'bloque' | 'indisponible';
export type PlanItem = { id: string; action: 'installer' | 'deja_ok' | 'bloque'; raison?: string };

/** Ordre d'installation : les dépendances d'abord (tri topologique, déterministe). Refuse les cycles et les identifiants inconnus. */
export function dependencyOrder(
  targets: readonly string[],
  catalog: readonly ResourceDef[] = CATALOG,
): string[] {
  const order: string[] = [];
  const visiting = new Set<string>();
  const done = new Set<string>();
  const find = (id: string): ResourceDef => {
    const found = catalog.find((item) => item.id === id);
    if (!found) throw new Error(`Ressource inconnue : ${id}`);
    return found;
  };
  const visit = (id: string): void => {
    if (done.has(id)) return;
    if (visiting.has(id)) throw new Error(`Dépendance circulaire autour de « ${id} ».`);
    visiting.add(id);
    for (const dep of find(id).depend) visit(dep);
    visiting.delete(id);
    done.add(id);
    order.push(id);
  };
  for (const id of targets) visit(id);
  return order;
}

/**
 * Plan d'installation : parcourt les cibles et leurs dépendances dans l'ordre ; une ressource déjà en place est ignorée,
 * une ressource qui ne s'installe pas toute seule, ou dont une dépendance est bloquée, est signalée « bloquée » avec la raison.
 */
export function buildPlan(
  targets: readonly string[],
  states: ReadonlyMap<string, State>,
  catalog: readonly ResourceDef[] = CATALOG,
): PlanItem[] {
  const blocked = new Map<string, string>();
  return dependencyOrder(targets, catalog).map((id): PlanItem => {
    const def = catalog.find((item) => item.id === id) as ResourceDef;
    const state = states.get(id) ?? 'absent';
    if (state === 'ok') return { id, action: 'deja_ok' };
    const parent = def.depend.find((dep) => blocked.has(dep));
    if (parent) {
      const raison = `Dépend de « ${byId(parent)?.nom ?? parent} », qui doit d'abord être résolue.`;
      blocked.set(id, raison);
      return { id, action: 'bloque', raison };
    }
    if (def.installer.length === 0 || state === 'indisponible') {
      const raison =
        state === 'indisponible'
          ? 'Le service privilégié de l’hôte ne répond pas.'
          : (def.manuel ?? 'Action manuelle nécessaire.');
      blocked.set(id, raison);
      return { id, action: 'bloque', raison };
    }
    return { id, action: 'installer' };
  });
}

/** Ressources requises (et leurs dépendances) à mettre en place pour que le mode réel fonctionne. */
export const requiredIds = (catalog: readonly ResourceDef[] = CATALOG): string[] =>
  catalog.filter((item) => item.requis).map((item) => item.id);
