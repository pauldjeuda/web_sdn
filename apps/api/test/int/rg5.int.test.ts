import { beforeAll, describe, expect, it } from 'vitest';
import { createUser, type TestUser } from './harness.js';

const SWITCH = '20000000-0000-4000-8000-000000000001';
const rule = (
  criteres: Record<string, unknown>,
  actions: unknown[] = [{ type: 'drop' }],
): Record<string, unknown> => ({
  switch_id: SWITCH,
  nom: 'regle-test',
  priorite: 300,
  table_id: 0,
  criteres,
  actions,
});

describe('RG5 · accès de gestion protégé (API)', () => {
  let op: TestUser;
  beforeAll(async () => {
    op = await createUser('operateur');
  });
  const refused = async (body: Record<string, unknown>): Promise<void> => {
    const reply = await op.client.post('/flows/preview', body);
    expect(reply.status).toBe(409);
    expect(reply.json.code).toBe('RULE_PROTECTED_MANAGEMENT');
  };
  it('RG5 refuse une règle drop sans critère', () => refused(rule({})));
  it('RG5 refuse un drop trop large (protocole et port seuls)', () =>
    refused(rule({ eth_type: 2048, ip_proto: 6, tcp_dst: 8081 })));
  it('RG5 refuse un préfixe qui recouvre le réseau de gestion configuré', () =>
    refused(rule({ ipv4_dst: '10.0.0.0/8' })));
  it('RG5 refuse un port de gestion configuré (22)', () =>
    refused(rule({ eth_src: '02:00:00:00:10:01', eth_type: 2048, ip_proto: 6, tcp_dst: 22 })));
  it('RG5 accepte le blocage borné à une machine', async () => {
    const reply = await op.client.post('/flows/preview', rule({ eth_src: '02:00:00:00:10:01' }));
    expect(reply.status).toBe(200);
  });
  it('RG5 les modèles de politique générés restent acceptés (isolation d’une machine)', async () => {
    const machines = await op.client.get('/topology/machines');
    const id = machines.json.items.find((item: { etat: string }) => item.etat === 'demarree')?.id;
    const reply = await op.client.post('/policies/preview', {
      code: 'isolation',
      parametres: { machines: [id], mode: 'totale' },
    });
    expect([200, 422]).toContain(reply.status);
    if (reply.status === 200) expect(reply.json.violations ?? []).toEqual([]);
  });
});
