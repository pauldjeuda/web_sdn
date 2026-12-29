/** Règles de protection des comptes, pures (testées en unitaire). */
export type AccountShape = {
  role: 'observateur' | 'operateur' | 'administrateur';
  etat: 'actif' | 'desactive' | 'supprime';
};
export type AccountChange = {
  role?: AccountShape['role'] | undefined;
  etat?: 'actif' | 'desactive' | 'supprime' | undefined;
};

/** Vrai si la modification retirerait au compte sa qualité d'administrateur actif alors qu'il est le dernier. */
export function removesLastAdmin(
  target: AccountShape,
  change: AccountChange,
  activeAdmins: number,
): boolean {
  if (target.role !== 'administrateur' || target.etat !== 'actif') return false;
  const demoted = change.role !== undefined && change.role !== 'administrateur';
  const removed = change.etat === 'desactive' || change.etat === 'supprime';
  return (demoted || removed) && activeAdmins <= 1;
}
