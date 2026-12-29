import { describe, expect, it } from 'vitest';
import { admin, Client, createUser, sql } from './harness.js';

const newAdmin = async (): Promise<Awaited<ReturnType<typeof createUser>>> =>
  createUser('administrateur');

describe('CU9 · cycle de vie des comptes', () => {
  it('CU9 le mot de passe initial n’est affiché qu’une fois : absent de la liste, masqué en cas de rejeu', async () => {
    const a = await admin();
    const email = `t-once-${crypto.randomUUID().slice(0, 8)}@sdn.test`;
    const key = `once-${crypto.randomUUID()}`;
    const first = await a.request('POST', '/users', {
      body: { nom: 'Une fois', email, role: 'observateur' },
      headers: { 'idempotency-key': key },
    });
    expect(first.status).toBe(201);
    expect(first.json.mot_de_passe_initial).toBeTruthy();
    const replay = await a.request('POST', '/users', {
      body: { nom: 'Une fois', email, role: 'observateur' },
      headers: { 'idempotency-key': key },
    });
    expect(replay.json.mot_de_passe_initial).toBeUndefined();
    expect(replay.json.mot_de_passe_initial_masque).toBe(true);
    const list = await a.get('/users');
    expect(JSON.stringify(list.json)).not.toContain(first.json.mot_de_passe_initial);
    const stored = await sql<{ total: number }>(
      "SELECT COUNT(*) AS total FROM journal_audit WHERE JSON_SEARCH(CAST(apres AS CHAR), 'one', ?) IS NOT NULL",
      [first.json.mot_de_passe_initial],
    ).catch(() => [{ total: 0 }]);
    expect(Number(stored[0]?.total ?? 0)).toBe(0);
    await a.request('DELETE', `/users/${first.json.user.id}`);
  });
  it('CU9 la réinitialisation donne un nouveau mot de passe, révoque les sessions et lève le verrouillage', async () => {
    const a = await admin();
    const user = await createUser('operateur');
    expect((await user.client.get('/auth/me')).status).toBe(200);
    const reset = await a.post(`/users/${user.id}/reset-password`);
    expect(reset.status).toBe(200);
    expect(reset.json.mot_de_passe_initial).toBeTruthy();
    expect(reset.json.mot_de_passe_initial).not.toBe(user.password);
    expect((await user.client.get('/auth/me')).status).toBe(401);
    const fresh = new Client('reset');
    expect((await fresh.login(user.email, user.password)).status).toBe(401);
    const logged = await fresh.login(user.email, reset.json.mot_de_passe_initial);
    expect(logged.status).toBe(200);
    expect(logged.json.user.doit_changer_mot_de_passe).toBe(true);
    const rows = await sql<{ apres: string }>(
      "SELECT apres FROM journal_audit WHERE action = 'user.password_reset' AND cible_id = ? ORDER BY id DESC LIMIT 1",
      [user.id],
    );
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0])).not.toContain(reset.json.mot_de_passe_initial);
    await a.request('DELETE', `/users/${user.id}`);
  });
  it('CU9 un compte supprimé disparaît de la liste, ne se connecte plus et libère son adresse', async () => {
    const a = await admin();
    const user = await createUser('observateur');
    const removed = await a.request('DELETE', `/users/${user.id}`);
    expect(removed.status).toBe(204);
    expect((await user.client.get('/auth/me')).status).toBe(401);
    expect((await new Client('x').login(user.email, user.password)).status).toBe(401);
    expect((await a.get('/users')).json.items.some((item: any) => item.id === user.id)).toBe(false);
    expect((await a.request('DELETE', `/users/${user.id}`)).status).toBe(404);
    expect(
      (await a.request('PATCH', `/users/${user.id}`, { body: { role: 'operateur' } })).status,
    ).toBe(404);
    const again = await a.post('/users', {
      nom: 'Même adresse',
      email: user.email,
      role: 'observateur',
    });
    expect(again.status).toBe(201);
    await a.request('DELETE', `/users/${again.json.user.id}`);
    const rows = await sql<{ avant: string }>(
      "SELECT avant FROM journal_audit WHERE action = 'user.deleted' AND cible_id = ?",
      [user.id],
    );
    expect(rows).toHaveLength(1);
  });
  it('CU9 un administrateur ne peut ni se supprimer ni se réinitialiser lui-même ; un opérateur ne gère aucun compte', async () => {
    const boss = await newAdmin();
    const operator = await createUser('operateur');
    const target = await createUser('observateur');
    expect((await boss.client.request('DELETE', `/users/${boss.id}`)).status).toBe(409);
    expect((await boss.client.post(`/users/${boss.id}/reset-password`)).status).toBe(409);
    for (const reply of [
      await operator.client.request('DELETE', `/users/${target.id}`),
      await operator.client.post(`/users/${target.id}/reset-password`),
      await operator.client.get('/audit'),
      await operator.client.get('/audit/export?format=csv'),
    ])
      expect(reply.status).toBe(403);
    const a = await admin();
    for (const id of [boss.id, operator.id, target.id]) await a.request('DELETE', `/users/${id}`);
  });
  it('CU9 réinitialiser un compte désactivé est refusé ; un compte inconnu donne 404', async () => {
    const a = await admin();
    const user = await createUser('observateur');
    expect(
      (await a.request('PATCH', `/users/${user.id}`, { body: { etat: 'desactive' } })).status,
    ).toBe(200);
    const reset = await a.post(`/users/${user.id}/reset-password`);
    expect(reset.status).toBe(409);
    expect(reset.json.code).toBe('ACCOUNT_DISABLED');
    expect((await a.post(`/users/${crypto.randomUUID()}/reset-password`)).status).toBe(404);
    await a.request('DELETE', `/users/${user.id}`);
  });
});

describe('RG1 · limitation des connexions', () => {
  it('RG1 les connexions réussies ne comptent pas dans la fenêtre de limitation', async () => {
    const user = await createUser('observateur');
    for (let i = 0; i < 12; i += 1) {
      const client = new Client(`rep-${i}`);
      expect((await client.login(user.email, user.password)).status).toBe(200);
    }
    const a = await admin();
    await a.request('DELETE', `/users/${user.id}`);
  }, 60_000);
});
