import type { Role } from '@sdn/shared';

/**
 * Registre unique des routes de l'API : méthode, chemin (relatif à /api/v1), niveau d'accès minimal.
 * Il alimente le contrôle d'accès (middleware), la limitation de débit et la matrice rôle × route testée.
 * Toute route absente de ce registre est refusée (404) avant d'atteindre un gestionnaire.
 */
export type Access = 'public' | Role;
export type RouteSpec = { method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'; path: string; access: Access; passwordChangeAllowed?: boolean };

const r = (method: RouteSpec['method'], path: string, access: Access, extra: Partial<RouteSpec> = {}): RouteSpec => ({ method, path, access, ...extra });

export const ROUTES: readonly RouteSpec[] = [
  r('GET', '/health', 'public'), r('GET', '/ready', 'public'), r('GET', '/version', 'public'),
  r('GET', '/auth/csrf', 'public'), r('POST', '/auth/login', 'public'),
  r('GET', '/auth/me', 'observateur', { passwordChangeAllowed: true }),
  r('POST', '/auth/logout', 'observateur', { passwordChangeAllowed: true }),
  r('POST', '/auth/change-password', 'observateur', { passwordChangeAllowed: true }),
  r('GET', '/topology', 'observateur'),
  r('GET', '/machines', 'observateur'), r('POST', '/machines', 'operateur'),
  r('POST', '/machines/:id/start', 'operateur'), r('POST', '/machines/:id/stop', 'operateur'),
  r('GET', '/machines/:id/console', 'operateur'),
  r('GET', '/flows', 'observateur'), r('POST', '/flows/preview', 'operateur'),
  r('GET', '/policies/templates', 'observateur'),
  r('POST', '/policies/preview', 'operateur'), r('POST', '/policies/apply', 'operateur'),
  r('GET', '/connectivity/probe', 'observateur'),
  r('GET', '/operations', 'operateur'), r('GET', '/operations/:id', 'operateur'),
  r('GET', '/operations/:id/rollback-preview', 'operateur'), r('POST', '/operations/:id/rollback', 'operateur'),
  r('GET', '/metrics/summary', 'observateur'), r('GET', '/metrics/history', 'observateur'), r('GET', '/alerts', 'observateur'),
  r('GET', '/reconciliation', 'observateur'), r('POST', '/reconciliation/run', 'operateur'), r('POST', '/reconciliation/fix', 'operateur'),
  r('GET', '/users', 'administrateur'), r('POST', '/users', 'administrateur'), r('PATCH', '/users/:id', 'administrateur'),
  r('GET', '/audit', 'administrateur'), r('GET', '/audit/verify', 'administrateur'),
  r('POST', '/simulator/faults', 'administrateur'), r('DELETE', '/simulator/faults/:id', 'administrateur'),
];

export const roleLevel: Record<Role, number> = { observateur: 0, operateur: 1, administrateur: 2 };
export const isMutation = (method: string): boolean => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
export const routeKey = (method: string, path: string): string => `${method.toUpperCase()} ${path}`;

const compiled = ROUTES.map((spec) => ({ spec, pattern: new RegExp(`^${spec.path.replace(/:[A-Za-z]+/g, '[^/]+')}/?$`) }));
export function findRoute(method: string, path: string): RouteSpec | undefined {
  return compiled.find((item) => item.spec.method === method.toUpperCase() && item.pattern.test(path))?.spec;
}
export function roleAllows(role: Role, access: Access): boolean { return access === 'public' || roleLevel[role] >= roleLevel[access]; }

type RouterLike = { stack: Array<{ route?: { path: string; methods: Record<string, boolean> } }> };
/** Routes réellement déclarées dans un routeur Express, au format « MÉTHODE /chemin ». */
export function expressRouteKeys(router: RouterLike): string[] {
  const keys: string[] = [];
  for (const layer of router.stack) {
    if (!layer.route) continue;
    for (const method of Object.keys(layer.route.methods)) keys.push(routeKey(method, layer.route.path));
  }
  return keys.sort();
}
