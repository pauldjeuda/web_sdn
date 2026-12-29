import { beforeAll, describe, expect, it } from 'vitest';
import { createUser, type TestUser } from './harness.js';

const HOST = '30000000-0000-4000-8000-000000000001';
const SWITCH = '20000000-0000-4000-8000-000000000001';
const machine = (nom: string): Record<string, unknown> => ({
  hote_id: HOST,
  switch_id: SWITCH,
  nom,
  vcpu: 1,
  memoire_mo: 512,
  disque_go: 5,
  image: 'debian-12',
});
const hostile = [
  '<script>alert(1)</script>',
  "'; DROP TABLE machines;--",
  '$(touch /tmp/pwned)',
  '`id`',
  'a b',
  '../../etc/passwd',
  'x'.repeat(300),
  'é\u0000z',
];

describe('saisies malveillantes', () => {
  let op: TestUser;
  beforeAll(async () => {
    op = await createUser('operateur');
  });
  it.each(hostile)('refuse un nom de machine hostile (%#)', async (nom) => {
    const reply = await op.client.post('/topology/machines', machine(nom));
    expect(reply.status).toBe(422);
    expect(reply.text).not.toContain('<script>');
  });
  it('refuse un nom de règle ou des critères hostiles', async () => {
    const reply = await op.client.post('/flows/preview', {
      switch_id: SWITCH,
      nom: '<img src=x onerror=alert(1)>',
      priorite: 1,
      table_id: 0,
      criteres: { ipv4_src: "1.1.1.1'; DROP TABLE regles_flux;--" },
      actions: [{ type: 'drop' }],
    });
    expect([409, 422]).toContain(reply.status);
    expect(reply.text).not.toContain('<img');
  });
  it('refuse les champs inconnus (mass assignment) et les types erronés', async () => {
    expect(
      (
        await op.client.post('/topology/machines', {
          ...machine('valide-1'),
          role: 'administrateur',
        })
      ).status,
    ).toBe(422);
    expect(
      (await op.client.post('/topology/machines', { ...machine('valide-2'), vcpu: '1; rm -rf /' }))
        .status,
    ).toBe(422);
  });
  it('refuse un JSON mal formé (400) et un corps trop gros (413)', async () => {
    expect((await op.client.request('POST', '/flows/preview', { raw: '{"nom":' })).status).toBe(
      400,
    );
    expect(
      (
        await op.client.request('POST', '/flows/preview', {
          raw: JSON.stringify({ nom: 'x'.repeat(400_000) }),
        })
      ).status,
    ).toBe(413);
  });
  it('les erreurs ne divulguent ni trace ni chemin interne', async () => {
    const reply = await op.client.request('POST', '/flows/preview', { raw: '{"nom":' });
    expect(reply.text).not.toMatch(/node_modules|at \w+ \(|\/home\//);
  });
  it('un compte ne peut pas être créé avec un rôle inventé ni par un non-administrateur', async () => {
    expect(
      (
        await op.client.post('/users', {
          nom: 'Pirate',
          email: 'p@sdn.test',
          role: 'administrateur',
        })
      ).status,
    ).toBe(403);
  });
});
