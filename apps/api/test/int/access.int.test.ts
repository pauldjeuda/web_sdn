import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { Client, createUser, type TestUser } from './harness.js';

// Les modules de l'API ne sont importés que pour comparer le registre aux routes Express (aucune connexion ouverte).
process.env.SDN_TEST_IMPORT = '1';

describe('RG2 · registre des routes', () => {
  it('RG2 chaque route Express figure dans le registre, et inversement', async () => {
    const { readEnv } = await import('./harness.js');
    Object.assign(process.env, {
      ...readEnv(),
      DB_HOST: '127.0.0.1',
      REDIS_URL: 'redis://127.0.0.1:6379',
      JWT_PRIVATE_KEY_PATH: resolve(import.meta.dirname, '../../../../keys/jwt.key'),
      JWT_PUBLIC_KEY_PATH: resolve(import.meta.dirname, '../../../../keys/jwt.pub'),
    });
    const { declaredRouteKeys } = await import('../../src/app.js');
    const { ROUTES, routeKey } = await import('../../src/access.js');
    const declared = new Set(declaredRouteKeys());
    const registered = new Set(ROUTES.map((spec) => routeKey(spec.method, spec.path)));
    expect([...declared].filter((key) => !registered.has(key))).toEqual([]);
    expect([...registered].filter((key) => !declared.has(key))).toEqual([]);
  });
});

describe('RG1/RG2 · matrice rôle × route', () => {
  let users: Record<'observateur' | 'operateur' | 'administrateur', TestUser>;
  let routes: typeof import('../../src/access.js');
  beforeAll(async () => {
    routes = await import('../../src/access.js');
    users = {
      observateur: await createUser('observateur'),
      operateur: await createUser('operateur'),
      administrateur: await createUser('administrateur'),
    };
  });
  const concrete = (path: string): string =>
    path.replace(':id', '00000000-0000-4000-8000-0000000000ff');
  const SKIP_WHEN_ALLOWED = new Set(['POST /auth/logout', 'POST /auth/change-password']);

  it('RG1 toute route non publique renvoie 401 sans session', async () => {
    const anonymous = new Client();
    for (const spec of routes.ROUTES.filter((item) => item.access !== 'public')) {
      const reply = await anonymous.request(spec.method, concrete(spec.path), {
        body: spec.method === 'GET' ? undefined : {},
        csrf: false,
      });
      expect(reply.status, `${spec.method} ${spec.path}`).toBe(401);
    }
  });
  it('RG2 chaque rôle insuffisant reçoit 403 et chaque rôle suffisant passe le contrôle d’accès', async () => {
    for (const role of ['observateur', 'operateur', 'administrateur'] as const) {
      for (const spec of routes.ROUTES.filter((item) => item.access !== 'public')) {
        const key = `${spec.method} ${spec.path}`;
        const allowed = routes.roleAllows(role, spec.access);
        if (allowed && SKIP_WHEN_ALLOWED.has(key)) continue;
        const reply = await users[role].client.request(spec.method, concrete(spec.path), {
          body: spec.method === 'GET' ? undefined : {},
        });
        if (allowed) expect([401, 403], `${role} → ${key}`).not.toContain(reply.status);
        else {
          expect(reply.status, `${role} → ${key} ${JSON.stringify(reply.json)}`).toBe(403);
          expect(reply.json.code).toBe('FORBIDDEN_ROLE');
        }
      }
    }
  });
  it('RG2 une route inconnue est refusée avant tout gestionnaire (404) et une méthode non déclarée aussi', async () => {
    expect((await users.administrateur.client.get('/inexistante')).status).toBe(404);
    expect(
      (
        await users.administrateur.client.request(
          'DELETE',
          '/users/00000000-0000-4000-8000-0000000000ff',
        )
      ).status,
    ).toBe(404);
  });
  it('RG6 le refus d’accès est journalisé', async () => {
    await users.observateur.client.post('/reconciliation/run');
    const journal = await users.administrateur.client.get('/audit?limit=200');
    expect(journal.status).toBe(200);
    expect(JSON.stringify(journal.json)).toContain('acces.refuse');
  });
});
