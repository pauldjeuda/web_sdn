import { beforeEach, describe, expect, it } from 'vitest';
import { admin, Client, createUser, sleep, sql } from './harness.js';

describe('Ressources annexes de l’hôte (mode simulé)', () => {
  // La matrice rôle × route (access.int.test.ts) lance elle aussi une installation : attendre que l'hôte soit libre.
  beforeEach(async () => {
    const a = await admin();
    for (let i = 0; i < 40 && (await a.get('/resources')).json.tache?.statut === 'en_cours'; i += 1)
      await sleep(250);
  });
  it('installe ce qui manque, dans l’ordre, puis l’hôte est prêt ; actions journalisées', async () => {
    const a = await admin();
    const before = await a.get('/resources');
    expect(before.status).toBe(200);
    expect(before.json.mode).toBe('simulated');
    const started = await a.post('/resources/install', {});
    expect(started.status).toBe(202);
    const ids = started.json.tache.etapes.map((item: { id: string }) => item.id);
    expect(ids.indexOf('ovs')).toBeLessThan(ids.indexOf('agent'));
    let state = before;
    for (let i = 0; i < 60; i += 1) {
      state = await a.get('/resources');
      if (state.json.tache.statut !== 'en_cours') break;
      await sleep(250);
    }
    expect(state.json.tache.id).toBe(started.json.tache.id);
    expect(state.json.tache.statut).toBe('succes');
    expect(state.json.pret).toBe(true);
    const logged = await sql<{ total: number }>(
      "SELECT COUNT(*) AS total FROM journal_audit WHERE cible_id=? AND action IN ('resource.installation','resource.installation_terminee')",
      [started.json.tache.id],
    );
    expect(Number(logged[0]!.total)).toBe(2);
  });
  it('une seule action à la fois ; ressource inconnue ou corps invalide refusés', async () => {
    const a = await admin();
    const [one, two] = await Promise.all([
      a.post('/resources/ovs/restart', {}),
      a.post('/resources/ovs/restart', {}),
    ]);
    expect([one.status, two.status].sort()).toEqual([202, 409]);
    await sleep(800);
    expect((await a.post('/resources/install', { ids: ['inconnue'] })).status).toBe(404);
    expect((await a.post('/resources/install', { commande: 'id' })).status).toBe(422);
    expect((await a.post('/resources/kvm/restart', {})).status).toBe(404);
  });
  it('réservé aux administrateurs', async () => {
    const user = await createUser('operateur');
    expect((await user.client.get('/resources')).status).toBe(403);
    expect((await user.client.post('/resources/install', {})).status).toBe(403);
  });
  it('premier administrateur : impossible dès qu’un compte existe, et jamais sans jeton CSRF', async () => {
    const anonymous = new Client();
    const status = await anonymous.get('/setup/status');
    expect(status.json.administrateur_a_creer).toBe(false);
    const body = { nom: 'Intrus', email: 'intrus@exemple.test', password: 'mot-de-passe-long' };
    expect((await anonymous.post('/setup/admin', body)).status).toBe(409);
    expect((await anonymous.request('POST', '/setup/admin', { body, csrf: false })).status).toBe(
      403,
    );
  });
});
