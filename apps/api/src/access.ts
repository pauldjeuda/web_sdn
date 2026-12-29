import type { Role } from '@sdn/shared';

/**
 * Registre unique des routes de l'API : méthode, chemin (relatif à /api/v1), niveau d'accès minimal.
 * Il alimente le contrôle d'accès (middleware), la limitation de débit et la matrice rôle × route testée.
 * Toute route absente de ce registre est refusée (404) avant d'atteindre un gestionnaire.
 */
export type Access = 'public' | Role;
export type RouteSpec = {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  path: string;
  access: Access;
  /** Autorisée même si le compte doit encore changer son mot de passe. */
  passwordChangeAllowed?: boolean;
  /** Mutation qui exige `Idempotency-Key` : une même clé ne produit qu'un seul effet (réponse rejouée). */
  idempotent?: boolean;
  resume: string;
  succes: number;
};

type Extra = Partial<Pick<RouteSpec, 'passwordChangeAllowed' | 'idempotent' | 'succes'>>;
const r = (
  method: RouteSpec['method'],
  path: string,
  access: Access,
  resume: string,
  extra: Extra = {},
): RouteSpec => ({
  method,
  path,
  access,
  resume,
  succes: extra.succes ?? (method === 'POST' ? 201 : 200),
  ...extra,
});
const mutation = (
  method: RouteSpec['method'],
  path: string,
  access: Access,
  resume: string,
  extra: Extra = {},
): RouteSpec => r(method, path, access, resume, { idempotent: true, ...extra });

const machineRoutes = (prefix: string): RouteSpec[] => [
  r('GET', prefix, 'observateur', 'Liste des machines (état voulu et observé).'),
  mutation('POST', prefix, 'operateur', 'Créer une machine (opération asynchrone).', {
    succes: 202,
  }),
  mutation(
    'POST',
    `${prefix}/:id/start`,
    'operateur',
    'Démarrer une machine (opération asynchrone).',
    { succes: 202 },
  ),
  mutation(
    'POST',
    `${prefix}/:id/stop`,
    'operateur',
    'Arrêter une machine (opération asynchrone).',
    { succes: 202 },
  ),
];

const topologyRoutes: RouteSpec[] = [
  r('GET', '/topology/switches', 'observateur', 'Liste des switchs (état voulu).'),
  mutation('POST', '/topology/switches', 'operateur', 'Créer un switch (opération asynchrone).', {
    succes: 202,
  }),
  mutation(
    'DELETE',
    '/topology/switches/:id',
    'operateur',
    'Supprimer un switch vide (opération asynchrone, compensable).',
    { succes: 202 },
  ),
  r('GET', '/topology/links', 'observateur', 'Liste des liens entre switchs.'),
  mutation(
    'POST',
    '/topology/links',
    'operateur',
    'Créer un lien entre deux switchs (refuse doublons et boucles).',
    { succes: 202 },
  ),
  mutation(
    'DELETE',
    '/topology/links/:id',
    'operateur',
    'Supprimer un lien (opération asynchrone, compensable).',
    { succes: 202 },
  ),
  mutation(
    'DELETE',
    '/topology/machines/:id',
    'operateur',
    'Supprimer une machine (opération asynchrone, compensable).',
    { succes: 202 },
  ),
  mutation(
    'PATCH',
    '/topology/machines/:id',
    'operateur',
    'Modifier les ressources d’une machine arrêtée.',
    { succes: 202 },
  ),
  mutation(
    'POST',
    '/topology/machines/:id/attach',
    'operateur',
    'Rattacher une machine arrêtée à un autre switch.',
    { succes: 202 },
  ),
  mutation(
    'PUT',
    '/topology/positions',
    'operateur',
    'Enregistrer les positions des nœuds de la carte.',
    { succes: 200 },
  ),
  r(
    'POST',
    '/topology/machines/:id/console',
    'operateur',
    'Ouvre la console : ticket VNC à usage unique, ou console factice explicite en mode simulé.',
    { succes: 200 },
  ),
];
export const ROUTES: readonly RouteSpec[] = [
  r('GET', '/health', 'public', 'Vivacité de l’API.'),
  r('GET', '/ready', 'public', 'Disponibilité de la base, du contrôleur et de l’agent.'),
  r('GET', '/version', 'public', 'Nom et version de l’API.'),
  r('GET', '/auth/csrf', 'public', 'Émet le jeton CSRF (cookie et corps).'),
  r('POST', '/auth/login', 'public', 'Ouvre une session (cookie HttpOnly).', { succes: 200 }),
  r('GET', '/auth/me', 'observateur', 'Compte connecté.', { passwordChangeAllowed: true }),
  r('POST', '/auth/logout', 'observateur', 'Ferme la session et révoque les sessions du compte.', {
    passwordChangeAllowed: true,
    succes: 200,
  }),
  r('POST', '/auth/change-password', 'observateur', 'Change le mot de passe.', {
    passwordChangeAllowed: true,
    succes: 200,
  }),
  r('GET', '/topology', 'observateur', 'Schéma du réseau : état voulu, état observé et écarts.'),
  ...machineRoutes('/topology/machines'),
  ...topologyRoutes,
  r(
    'GET',
    '/flows',
    'observateur',
    'Règles de circulation voulues, avec leur état de synchronisation.',
  ),
  r('GET', '/flows/:id', 'observateur', 'Détail d’une règle de circulation.'),
  r(
    'POST',
    '/flows',
    'operateur',
    'Crée une règle manuelle en brouillon (conflits bloquants refusés, avertissements à acquitter).',
    { succes: 201, idempotent: true },
  ),
  r('PATCH', '/flows/:id', 'operateur', 'Modifie une règle en brouillon.', { idempotent: true }),
  r(
    'DELETE',
    '/flows/:id',
    'operateur',
    'Supprime un brouillon, ou retire une règle appliquée par opération.',
    { succes: 202, idempotent: true },
  ),
  r(
    'POST',
    '/flows/:id/apply',
    'operateur',
    'Applique une règle brouillon sur le switch (opération).',
    { succes: 202, idempotent: true },
  ),
  mutation(
    'POST',
    '/flows/:id/reapply',
    'operateur',
    'Réapplique une règle désynchronisée (écart observé) sur son switch (opération).',
    { succes: 202 },
  ),
  r(
    'POST',
    '/flows/preview',
    'operateur',
    'Aperçu d’une règle : conflits et protection de la gestion (RG5).',
    { succes: 200 },
  ),
  r('GET', '/policies/templates', 'observateur', 'Catalogue des modèles de politiques.'),
  r('GET', '/policies/instances', 'observateur', 'Modèles de politiques actuellement appliqués.'),
  mutation(
    'DELETE',
    '/policies/instances/:id',
    'operateur',
    'Retire un modèle appliqué (opération asynchrone).',
    { succes: 202 },
  ),
  r('POST', '/policies/preview', 'operateur', 'Aperçu d’un modèle de politique.', { succes: 200 }),
  mutation(
    'POST',
    '/policies/apply',
    'operateur',
    'Applique un modèle de politique (opération asynchrone).',
    { succes: 202 },
  ),
  r('GET', '/connectivity/probe', 'observateur', 'Sonde de connectivité entre deux machines.'),
  r('GET', '/operations', 'operateur', 'Historique des opérations.'),
  r('GET', '/operations/:id', 'operateur', 'Détail d’une opération.'),
  r('GET', '/operations/:id/rollback-preview', 'operateur', 'Effet d’une annulation.'),
  mutation(
    'POST',
    '/operations/:id/rollback',
    'operateur',
    'Annule une opération (opération asynchrone).',
    { succes: 202 },
  ),
  r('GET', '/metrics', 'observateur', 'Résumé et historique du trafic (24 h).'),
  r('GET', '/metrics/summary', 'observateur', 'Indicateurs courants.'),
  r('GET', '/metrics/history', 'observateur', 'Historique des mesures sur une fenêtre.'),
  r(
    'GET',
    '/metrics/ports',
    'observateur',
    'Débit instantané (rx/tx) et compteurs de chaque port de switch.',
  ),
  r(
    'GET',
    '/metrics/ports/history',
    'observateur',
    'Historique de débit d’un port (dpid, port_no, fenêtre ≤ 24 h).',
  ),
  r('GET', '/metrics/links', 'observateur', 'Débit mesuré de chaque lien dans les deux sens.'),
  r('GET', '/alerts', 'observateur', 'Alertes ouvertes ou résolues.'),
  r('GET', '/reconciliation', 'observateur', 'Dernier rapport de comparaison voulu / réel.'),
  r(
    'POST',
    '/reconciliation/run',
    'operateur',
    'Compare immédiatement l’état voulu et l’état réel.',
    { succes: 202 },
  ),
  r('GET', '/reconciliation/history', 'observateur', 'Historique des comparaisons (50 dernières).'),
  mutation(
    'POST',
    '/reconciliation/fix',
    'operateur',
    'Corrige tous les écarts corrigeables, ou ceux choisis (`cibles`), par opération asynchrone.',
    { succes: 202 },
  ),
  r('GET', '/users', 'administrateur', 'Liste des comptes.'),
  mutation(
    'POST',
    '/users',
    'administrateur',
    'Crée un compte (mot de passe initial affiché une fois).',
  ),
  mutation('PATCH', '/users/:id', 'administrateur', 'Modifie le rôle ou l’état d’un compte.'),
  mutation(
    'POST',
    '/users/:id/reset-password',
    'administrateur',
    'Réinitialise le mot de passe d’un compte (nouveau mot de passe initial affiché une fois).',
    { succes: 200 },
  ),
  mutation(
    'DELETE',
    '/users/:id',
    'administrateur',
    'Supprime (anonymise) un compte ; le dernier administrateur actif est protégé.',
    { succes: 204 },
  ),
  r(
    'GET',
    '/setup/status',
    'public',
    'Première installation : indique si le premier administrateur reste à créer.',
  ),
  r(
    'POST',
    '/setup/admin',
    'public',
    'Crée le premier administrateur (une seule fois, depuis l’hôte lui-même).',
  ),
  r(
    'GET',
    '/resources',
    'administrateur',
    'Ressources annexes de l’hôte : état, dépendances et dernière tâche.',
  ),
  mutation(
    'POST',
    '/resources/install',
    'administrateur',
    'Installe et configure les ressources manquantes, dans l’ordre des dépendances.',
    { succes: 202 },
  ),
  mutation(
    'POST',
    '/resources/:id/restart',
    'administrateur',
    'Redémarre le service associé à une ressource.',
    { succes: 202 },
  ),
  r(
    'GET',
    '/audit',
    'administrateur',
    'Journal d’audit filtrable (auteur, action, résultat, cible, opération, dates) avec pagination par curseur.',
  ),
  r(
    'GET',
    '/audit/export',
    'administrateur',
    'Export CSV ou JSON du journal filtré, signé (HMAC-SHA256, en-tête X-Audit-Signature).',
  ),
  r(
    'POST',
    '/audit/export/verify',
    'administrateur',
    'Vérifie la signature d’un export du journal.',
    { succes: 200 },
  ),
  r('GET', '/audit/verify', 'administrateur', 'Vérifie la chaîne d’empreintes du journal.'),
  mutation(
    'POST',
    '/simulator/faults',
    'administrateur',
    'Injecte une panne (mode simulé uniquement).',
  ),
  mutation('DELETE', '/simulator/faults/:id', 'administrateur', 'Retire une panne simulée.', {
    succes: 204,
  }),
];

export const roleLevel: Record<Role, number> = { observateur: 0, operateur: 1, administrateur: 2 };
export const isMutation = (method: string): boolean =>
  ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
export const routeKey = (method: string, path: string): string => `${method.toUpperCase()} ${path}`;

const compiled = ROUTES.map((spec) => ({
  spec,
  pattern: new RegExp(`^${spec.path.replace(/:[A-Za-z]+/g, '[^/]+')}/?$`),
}));
export function findRoute(method: string, path: string): RouteSpec | undefined {
  return compiled.find(
    (item) => item.spec.method === method.toUpperCase() && item.pattern.test(path),
  )?.spec;
}
export function roleAllows(role: Role, access: Access): boolean {
  return access === 'public' || roleLevel[role] >= roleLevel[access];
}

type RouterLike = {
  stack: Array<{ route?: { path: string | string[]; methods: Record<string, boolean> } }>;
};
/** Routes réellement déclarées dans un routeur Express, au format « MÉTHODE /chemin ». */
export function expressRouteKeys(router: RouterLike): string[] {
  const keys: string[] = [];
  for (const layer of router.stack) {
    if (!layer.route) continue;
    const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
    for (const method of Object.keys(layer.route.methods))
      for (const path of paths) keys.push(routeKey(method, path));
  }
  return keys.sort();
}
