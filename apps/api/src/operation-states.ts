/**
 * Machine d'états d'une opération (cahier de conception, diagramme 6.6).
 *
 *   en_attente → validation → application → verification → appliquee
 *   validation → refusee                (invalide, conflit ou cible verrouillée)
 *   application | verification → retour_arriere → annulee
 *   retour_arriere → echec              (retour impossible)
 *   en_attente → echec                  (exception technique : la file de tâches est indisponible)
 */
export const OPERATION_STATUSES = [
  'en_attente',
  'validation',
  'application',
  'verification',
  'appliquee',
  'refusee',
  'retour_arriere',
  'annulee',
  'echec',
] as const;
export type OperationStatus = (typeof OPERATION_STATUSES)[number];

export const TRANSITIONS: Readonly<Record<OperationStatus, readonly OperationStatus[]>> = {
  en_attente: ['validation', 'echec'],
  validation: ['application', 'refusee'],
  application: ['verification', 'retour_arriere'],
  verification: ['appliquee', 'retour_arriere'],
  retour_arriere: ['annulee', 'echec'],
  appliquee: [],
  refusee: [],
  annulee: [],
  echec: [],
};
export const TERMINAL_STATUSES: readonly OperationStatus[] = [
  'appliquee',
  'refusee',
  'annulee',
  'echec',
];
export const ACTIVE_STATUSES: readonly OperationStatus[] = [
  'en_attente',
  'validation',
  'application',
  'verification',
  'retour_arriere',
];

export const canTransition = (from: OperationStatus, to: OperationStatus): boolean =>
  TRANSITIONS[from].includes(to);
export function assertTransition(from: OperationStatus, to: OperationStatus): void {
  if (!canTransition(from, to)) throw new Error(`INVALID_TRANSITION:${from}->${to}`);
}
