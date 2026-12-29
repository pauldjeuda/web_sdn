import { describe, expect, it } from 'vitest';
import {
  cidrContains,
  cookieForRule,
  detectConflicts,
  overlap,
  protectsManagement,
  type RuleSpec,
} from '../src/index.js';

const baseRule = (overrides: Partial<RuleSpec> = {}): RuleSpec => ({
  switch_id: '00000000-0000-4000-8000-000000000001',
  nom: 'bloquer-web',
  priorite: 400,
  table_id: 0,
  criteres: { eth_type: 0x0800, ip_proto: 6, tcp_dst: 443 },
  actions: [{ type: 'drop' }],
  ...overrides,
});

describe('network model primitives', () => {
  it('recognizes nested CIDRs and disjoint ranges', () => {
    expect(cidrContains('10.0.0.0/8', '10.1.0.1/32')).toBe(true);
    expect(overlap({ ipv4_src: '10.0.0.0/8' }, { ipv4_src: '11.0.0.0/8' })).toBe(false);
  });
  it('treats an absent criterion as a wildcard', () => {
    expect(overlap({}, { tcp_dst: 443 })).toBe(true);
  });
  it('rejects management traffic drops and allows unrelated service ports', () => {
    expect(protectsManagement(baseRule(), { cidrs: ['10.0.0.0/24'], ports: [22, 443] })).toBe(
      false,
    );
    expect(
      protectsManagement(
        baseRule({
          criteres: { eth_src: '02:00:00:00:10:01', eth_type: 0x0800, ip_proto: 6, tcp_dst: 80 },
        }),
        { cidrs: ['10.0.0.0/24'], ports: [22, 3000] },
      ),
    ).toBe(true);
  });
  it('detects duplicate and contradictory equal-priority rules', () => {
    const candidate = baseRule();
    expect(
      detectConflicts(candidate, [baseRule({ id: '1' })]).some(
        (item) => item.code === 'RULE_DUPLICATE',
      ),
    ).toBe(true);
    expect(
      detectConflicts(baseRule({ actions: [{ type: 'output', port: 'NORMAL' }] }), [
        candidate,
      ]).some((item) => item.code === 'RULE_CONTRADICTION'),
    ).toBe(true);
  });
  it('keeps the managed cookie prefix and uses hex strings', () => {
    expect(cookieForRule(42)).toBe('0x53444E000000002a');
  });
});

describe('RG5 · accès de gestion protégé', () => {
  const management = { cidrs: ['10.0.0.0/24'], ports: [22, 6653] };
  const block = (criteres: RuleSpec['criteres']): RuleSpec =>
    baseRule({ criteres, actions: [{ type: 'drop' }] });
  it('RG5 refuse une règle drop sans aucun critère', () => {
    expect(protectsManagement(block({}), management)).toBe(false);
  });
  it('RG5 refuse une règle drop trop large (protocole seul, sans machine ni adresse visée)', () => {
    expect(protectsManagement(block({ eth_type: 0x0800, ip_proto: 6 }), management)).toBe(false);
    expect(
      protectsManagement(block({ eth_type: 0x0800, ip_proto: 6, tcp_dst: 8080 }), management),
    ).toBe(false);
  });
  it('RG5 refuse un préfixe qui recouvre le réseau de gestion (0.0.0.0/0 ou /8)', () => {
    expect(protectsManagement(block({ ipv4_dst: '0.0.0.0/0' }), management)).toBe(false);
    expect(protectsManagement(block({ ipv4_src: '10.0.0.0/8' }), management)).toBe(false);
    expect(protectsManagement(block({ ipv4_dst: '10.0.0.7/32' }), management)).toBe(false);
  });
  it('RG5 refuse un port de gestion même avec une machine visée, et une adresse illisible', () => {
    expect(
      protectsManagement(
        block({ eth_src: '02:00:00:00:10:01', ip_proto: 6, tcp_dst: 22 }),
        management,
      ),
    ).toBe(false);
    expect(protectsManagement(block({ ipv4_dst: 'pas-une-adresse' }), management)).toBe(false);
  });
  it('RG5 refuse une redirection trop large mais accepte « laisser passer »', () => {
    expect(
      protectsManagement(
        baseRule({ criteres: {}, actions: [{ type: 'output', port: 3 }] }),
        management,
      ),
    ).toBe(false);
    expect(
      protectsManagement(
        baseRule({ criteres: {}, actions: [{ type: 'output', port: 'NORMAL' }] }),
        management,
      ),
    ).toBe(true);
  });
  it('RG5 accepte le blocage borné à une machine ou à une adresse hors gestion', () => {
    expect(protectsManagement(block({ eth_src: '02:00:00:00:10:01' }), management)).toBe(true);
    expect(protectsManagement(block({ ipv4_dst: '192.168.50.4/32' }), management)).toBe(true);
  });
});
