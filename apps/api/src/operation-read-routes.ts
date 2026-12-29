import type { Router } from 'express';
import type { Problem, SelectRows } from './route-types.js';

type Deps = {
  problem: Problem;
  selectRows: SelectRows;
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
function decoded<T>(value: T | string | null): T | null {
  return value === null ? null : typeof value === 'string' ? (JSON.parse(value) as T) : value;
}
export function registerOperationReadRoutes(api: Router, deps: Deps): void {
  const { problem, selectRows } = deps;
  api.get('/operations/:id', async (req, res) => {
    const [item] = await selectRows<DbOperation>('SELECT * FROM operations WHERE id=:id LIMIT 1', {
      id: req.params.id,
    });
    if (!item) return problem(res, 404, 'NOT_FOUND', 'Opération introuvable.');
    res.json({
      ...item,
      parametres: decoded(item.parametres),
      etat_precedent: decoded(item.etat_precedent),
      etapes: decoded(item.etapes),
      erreur: decoded(item.erreur),
    });
  });
}
