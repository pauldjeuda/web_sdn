import { describe, expect, it } from 'vitest';
import { createUser, openWs, sleep } from './harness.js';

describe('WebSocket /ws', () => {
  it('refuse sans session (401)', async () => {
    expect((await openWs({})).status).toBe(401);
  });
  it('refuse une origine étrangère ou absente (403)', async () => {
    const user = await createUser('observateur');
    expect(
      (await openWs({ origin: 'https://evil.example', cookie: user.client.cookieHeader })).status,
    ).toBe(403);
    expect((await openWs({ origin: null, cookie: user.client.cookieHeader })).status).toBe(403);
  });
  it('refuse une session révoquée (401)', async () => {
    const user = await createUser('observateur');
    const cookie = user.client.cookieHeader;
    await user.client.post('/auth/logout');
    expect((await openWs({ cookie })).status).toBe(401);
  });
  it('RG2 un observateur ne reçoit pas les événements réservés aux opérateurs', async () => {
    const observer = await createUser('observateur');
    const operator = await createUser('operateur');
    const [obs, ope] = await Promise.all([
      openWs({ cookie: observer.client.cookieHeader }),
      openWs({ cookie: operator.client.cookieHeader }),
    ]);
    expect(obs.opened && ope.opened).toBe(true);
    const machines = await operator.client.get('/topology/machines');
    const id = machines.json.items[0].id as string;
    expect((await operator.client.post(`/topology/machines/${id}/start`)).status).toBeLessThan(300);
    await sleep(2500);
    const kinds = (outcome: typeof obs): string[] => outcome.events.map((item) => item.event);
    expect(kinds(ope)).toContain('operation.updated');
    expect(kinds(obs)).not.toContain('operation.updated');
    obs.close();
    ope.close();
  });
});
