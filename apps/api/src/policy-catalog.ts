/** Catalogue des modèles de politiques (CU6). Inséré en base par la migration 005 ; l'API le lit dans `modeles_politiques`. */
export type CatalogueChamp = {
  nom: string;
  type: 'machines' | 'machine' | 'choix' | 'entier' | 'liste';
  libelle: string;
  valeurs?: string[];
  min?: number;
  max?: number;
  defaut?: string | number;
};
export const CATALOGUE: Array<{
  code: string;
  nom: string;
  description: string;
  champs: CatalogueChamp[];
}> = [
  {
    code: 'isolation',
    nom: 'Isolation',
    description:
      'Isole une ou plusieurs machines : totalement, ou en groupe (les machines choisies se parlent entre elles, y compris à travers plusieurs switchs).',
    champs: [
      { nom: 'machines', type: 'machines', libelle: 'Machines à isoler' },
      {
        nom: 'mode',
        type: 'choix',
        libelle: 'Mode',
        valeurs: ['totale', 'groupe'],
        defaut: 'totale',
      },
    ],
  },
  {
    code: 'pare_feu_simple',
    nom: 'Pare-feu simple',
    description:
      'Autorise ou bloque des protocoles, ports et réseaux distants pour une machine, avec une politique par défaut.',
    champs: [
      { nom: 'machine', type: 'machine', libelle: 'Machine protégée' },
      {
        nom: 'politique_defaut',
        type: 'choix',
        libelle: 'Politique par défaut',
        valeurs: ['autoriser', 'bloquer'],
        defaut: 'autoriser',
      },
      {
        nom: 'regles',
        type: 'liste',
        libelle: 'Exceptions (sens, protocole, port, réseau distant, action)',
        max: 20,
      },
    ],
  },
  {
    code: 'limitation_debit',
    nom: 'Limitation de débit',
    description:
      'Limite le débit entrant et/ou sortant d’une machine à l’aide d’un meter OpenFlow.',
    champs: [
      { nom: 'machine', type: 'machine', libelle: 'Machine limitée' },
      {
        nom: 'debit_max_kbps',
        type: 'entier',
        libelle: 'Débit maximal (kbit/s)',
        min: 64,
        max: 1_000_000,
      },
      {
        nom: 'sens',
        type: 'choix',
        libelle: 'Sens',
        valeurs: ['entrant', 'sortant', 'les_deux'],
        defaut: 'les_deux',
      },
    ],
  },
];
