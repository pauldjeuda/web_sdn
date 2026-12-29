const LABELS: Record<string, string> = {
  creer_switch: 'Création d’un switch',
  supprimer_switch: 'Suppression d’un switch',
  creer_lien: 'Câblage',
  supprimer_lien: 'Débranchement',
  creer_machine: 'Création d’une machine',
  supprimer_machine: 'Suppression d’une machine',
  modifier_machine: 'Modification d’une machine',
  demarrer_machine: 'Démarrage d’une machine',
  arreter_machine: 'Arrêt d’une machine',
  appliquer_regle: 'Application d’une règle',
  supprimer_regle: 'Retrait d’une règle',
  appliquer_modele: 'Application d’un modèle',
  retirer_modele: 'Retrait d’un modèle',
  reconcilier: 'Correction des écarts',
  annuler: 'Retour arrière',
};
/** Nom d'une opération tel qu'on le dirait ; une opération inconnue garde son nom technique. */
export const operationName = (type: string): string => LABELS[type] ?? type.replaceAll('_', ' ');
