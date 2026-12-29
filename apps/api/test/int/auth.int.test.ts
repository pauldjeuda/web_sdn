import { describe, expect, it } from 'vitest';
import { Client, admin, createUser, env, sql } from './harness.js';

const MAX = Number(env.LOGIN_MAX_FAILURES ?? 5);
const wrong = 'mauvais-mot-de-passe-1';

describe('CU1 · verrouillage de compte', () => {
  it('RG1 le verrou est vérifié avant le mot de passe : même réponse, bon ou mauvais mot de passe', async () => {
    const user = await createUser('observateur');
    const attacker = new Client();
    let last;
    for (let i = 0; i < MAX; i += 1) last = await attacker.login(user.email, wrong);
    expect(last?.status, 'la dernière tentative déclenche le verrou').toBe(423);
    const bad = await attacker.login(user.email, wrong);
    const good = await attacker.login(user.email, user.password);
    expect(bad.status).toBe(423);
    expect(good.status).toBe(423);
    expect(good.json.code).toBe('AUTH_ACCOUNT_LOCKED');
    expect(good.json.code).toBe(bad.json.code);
    expect(good.json.detail).toBe(bad.json.detail);
    expect(good.headers.get('set-cookie') ?? '').not.toContain('sdn_session=ey');
    const journal = await (await admin()).get('/audit?limit=200');
    expect(JSON.stringify(journal.json)).toContain('auth.login_blocked');
  });
  it('RG1 le compte se déverrouille à l’échéance et le compteur repart de zéro', async () => {
    const user = await createUser('observateur');
    const client = new Client();
    for (let i = 0; i < MAX; i += 1) await client.login(user.email, wrong);
    expect((await client.login(user.email, user.password)).status).toBe(423);
    await sql(
      'UPDATE utilisateurs SET verrouille_jusqua = NOW() - INTERVAL 1 MINUTE WHERE email = ?',
      [user.email],
    );
    expect(
      (await client.login(user.email, wrong)).status,
      'une erreur isolée après déblocage ne reverrouille pas',
    ).toBe(401);
    expect((await client.login(user.email, user.password)).status).toBe(200);
  });
  it('un compte inexistant et un mauvais mot de passe reçoivent la même réponse 401', async () => {
    const user = await createUser('observateur');
    const client = new Client();
    const unknown = await client.login(`inconnu-${crypto.randomUUID()}@sdn.test`, wrong);
    const known = await client.login(user.email, wrong);
    expect(unknown.status).toBe(401);
    expect(known.status).toBe(401);
    expect(unknown.json.detail).toBe(known.json.detail);
  });
});

describe('CU1 · limitation de débit de connexion', () => {
  it('la limite est par compte : un compte saturé n’empêche pas un autre de se connecter', async () => {
    const victim = await createUser('observateur');
    const other = await createUser('observateur');
    const client = new Client();
    const email = `cible-${crypto.randomUUID()}@sdn.test`;
    const statuses: number[] = [];
    for (let i = 0; i < 15; i += 1) statuses.push((await client.login(email, wrong)).status);
    expect(statuses).toContain(429);
    expect((await new Client().login(other.email, other.password)).status).toBe(200);
    expect((await new Client().login(victim.email, victim.password)).status).toBe(200);
  });
  it('la réponse 429 indique Retry-After', async () => {
    const client = new Client();
    const email = `retry-${crypto.randomUUID()}@sdn.test`;
    let reply;
    for (let i = 0; i < 15; i += 1) {
      reply = await client.login(email, wrong);
      if (reply.status === 429) break;
    }
    expect(reply?.status).toBe(429);
    expect(Number(reply?.headers.get('retry-after'))).toBeGreaterThan(0);
  });
  it('derrière Nginx, l’adresse journalisée est celle du client et un X-Forwarded-For forgé est ignoré', async () => {
    const client = new Client();
    const email = `ip-${crypto.randomUUID()}@sdn.test`;
    await client.refreshCsrf();
    await client.request('POST', '/auth/login', {
      body: { email, password: wrong },
      idem: false,
      headers: { 'x-forwarded-for': '203.0.113.77' },
    });
    const rows = await sql<{ ip: string }>(
      'SELECT ip FROM journal_audit WHERE auteur_email = ? ORDER BY id DESC LIMIT 1',
      [email],
    );
    expect(rows[0]?.ip).toBeTruthy();
    expect(rows[0]?.ip).not.toContain('203.0.113.77');
  });
});

describe('CSRF, cookies et en-têtes', () => {
  it('toute mutation sans jeton CSRF ou avec un jeton différent est refusée (403)', async () => {
    const op = await createUser('operateur');
    expect(
      (await op.client.request('POST', '/reconciliation/run', { body: {}, csrf: false })).status,
    ).toBe(403);
    expect(
      (
        await op.client.request('POST', '/reconciliation/run', {
          body: {},
          csrf: 'jeton-different',
        })
      ).status,
    ).toBe(403);
    expect((await op.client.request('POST', '/reconciliation/run', { body: {} })).status).not.toBe(
      403,
    );
  });
  it('la connexion sans jeton CSRF est refusée', async () => {
    const reply = await new Client().request('POST', '/auth/login', {
      body: { email: 'a@sdn.test', password: 'x' },
      csrf: false,
      idem: false,
    });
    expect(reply.status).toBe(403);
  });
  it('le cookie de session est HttpOnly, SameSite=Strict et Path=/ ; aucun jeton dans le corps', async () => {
    const user = await createUser('observateur', { changePassword: false });
    const client = new Client();
    const reply = await client.login(user.email, user.password);
    const cookie =
      reply.headers.getSetCookie().find((line) => line.startsWith('sdn_session=')) ?? '';
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(cookie).toMatch(/Path=\//);
    expect(reply.text).not.toMatch(/eyJ/);
    if (env.COOKIE_SECURE === 'true') expect(cookie).toMatch(/Secure/i);
  });
  it('les en-têtes de sécurité sont présents', async () => {
    const reply = await new Client().get('/health');
    expect(reply.headers.get('x-content-type-options')).toBe('nosniff');
    expect(reply.headers.get('referrer-policy')).toBe('no-referrer');
    expect(reply.headers.get('content-security-policy') ?? '').toContain("frame-ancestors 'none'");
    expect(reply.headers.get('x-powered-by')).toBeNull();
  });
  it('une origine étrangère est refusée', async () => {
    const reply = await new Client().request('GET', '/health', {
      headers: { origin: 'https://evil.example' },
    });
    expect(reply.status).toBe(403);
  });
});

describe('sessions révoquées', () => {
  it('RG1 après déconnexion, l’ancien cookie ne donne plus accès', async () => {
    const user = await createUser('observateur');
    const stolen = new Client();
    stolen.importCookies(user.client.exportCookies());
    expect((await stolen.get('/topology')).status).not.toBe(401);
    expect((await user.client.post('/auth/logout')).status).toBeLessThan(300);
    expect((await stolen.get('/auth/me')).status).toBe(401);
  });
  it('RG1 un compte désactivé perd immédiatement sa session', async () => {
    const user = await createUser('operateur');
    const a = await admin();
    expect((await user.client.get('/auth/me')).status).toBe(200);
    expect(
      (await a.request('PATCH', `/users/${user.id}`, { body: { etat: 'desactive' } })).status,
    ).toBe(200);
    expect((await user.client.get('/auth/me')).status).toBe(401);
    expect((await new Client().login(user.email, user.password)).status).toBe(401);
  });
  it('RG1 le changement de mot de passe révoque les autres sessions', async () => {
    const user = await createUser('observateur');
    const other = new Client();
    await other.login(user.email, user.password);
    expect((await other.get('/auth/me')).status).toBe(200);
    const changed = await user.client.post('/auth/change-password', {
      currentPassword: user.password,
      newPassword: `Autre-${crypto.randomUUID()}-Wq1`,
    });
    expect(changed.status).toBe(200);
    expect((await other.get('/auth/me')).status).toBe(401);
  });
  it('un jeton falsifié est refusé', async () => {
    const client = new Client();
    client.importCookies({ sdn_session: 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.' });
    expect((await client.get('/auth/me')).status).toBe(401);
  });
});
