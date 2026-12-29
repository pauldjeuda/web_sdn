import { describe, expect, it } from 'vitest';
import {
  compileFirewall,
  compileIsolation,
  compileRateLimit,
  evaluatePath,
  protectsManagement,
  type NetworkModel,
} from '../src/index.js';

const S = (n: number): string => `00000000-0000-4000-8000-00000000000${n}`;
const machine = (id: string, sw: number, last: number): NetworkModel['machines'][number] => ({
  id,
  switch_id: S(sw),
  mac: `02:00:00:00:00:0${last}`,
  etat: 'demarree',
});
const refs = (model: NetworkModel): Array<{ id: string; switch_id: string; mac: string }> =>
  model.machines.map((m) => ({ id: m.id, switch_id: m.switch_id, mac: m.mac }));
// s1 — s2 — s3, une machine par switch
const base: NetworkModel = {
  machines: [machine('a', 1, 1), machine('b', 3, 2), machine('c', 2, 3), machine('d', 3, 4)],
  switches: [1, 2, 3].map((n) => ({ id: S(n), etat: 'actif' as const })),
  liens: [
    { a: S(1), b: S(2), etat: 'actif' },
    { a: S(2), b: S(3), etat: 'actif' },
  ],
  regles: [],
};
const withRules = (regles: NetworkModel['regles']): NetworkModel => ({ ...base, regles });
const allowed = (
  model: NetworkModel,
  src: string,
  dst: string,
  extra: { proto?: 1 | 6 | 17; port?: number } = {},
): boolean => evaluatePath(model, { src, dst, ...extra }).allowed;

describe('CU6 · isolation', () => {
  it('CU6 isolation totale : la machine isolée ne parle plus à personne, même à travers plusieurs switchs', () => {
    const model = withRules(
      compileIsolation({ machines: ['a'], mode: 'totale' }, refs(base)).regles,
    );
    for (const other of ['b', 'c', 'd']) {
      expect(allowed(model, 'a', other)).toBe(false);
      expect(allowed(model, other, 'a')).toBe(false);
    }
    expect(allowed(model, 'b', 'c')).toBe(true);
  });
  it('CU6 isolation de groupe inter-switchs : les membres se parlent (s1 ↔ s3), pas avec l’extérieur', () => {
    const model = withRules(
      compileIsolation({ machines: ['a', 'b'], mode: 'groupe' }, refs(base)).regles,
    );
    expect(allowed(model, 'a', 'b')).toBe(true);
    expect(allowed(model, 'b', 'a')).toBe(true);
    expect(allowed(model, 'a', 'c')).toBe(false);
    expect(allowed(model, 'c', 'b')).toBe(false);
    expect(allowed(model, 'd', 'a')).toBe(false);
    expect(allowed(model, 'c', 'd')).toBe(true);
  });
});
describe('CU6 · pare-feu simple', () => {
  it('CU6 politique par défaut « bloquer » avec exception TCP 80 entrante', () => {
    const result = compileFirewall(
      {
        machine: 'b',
        politique_defaut: 'bloquer',
        regles: [{ sens: 'entrant', protocole: 'tcp', port: 80, action: 'autoriser' }],
      },
      refs(base),
    );
    const model = withRules(result.regles);
    expect(allowed(model, 'a', 'b', { proto: 6, port: 80 })).toBe(true);
    expect(allowed(model, 'a', 'b', { proto: 6, port: 22 })).toBe(false);
    expect(allowed(model, 'a', 'b', { proto: 17, port: 80 })).toBe(false);
    expect(allowed(model, 'a', 'c', { proto: 6, port: 22 })).toBe(true);
  });
  it('CU6 politique « autoriser » avec blocage d’un port sortant', () => {
    const model = withRules(
      compileFirewall(
        {
          machine: 'a',
          politique_defaut: 'autoriser',
          regles: [{ sens: 'sortant', protocole: 'tcp', port: 23, action: 'bloquer' }],
        },
        refs(base),
      ).regles,
    );
    expect(allowed(model, 'a', 'b', { proto: 6, port: 23 })).toBe(false);
    expect(allowed(model, 'a', 'b', { proto: 6, port: 80 })).toBe(true);
  });
  it('RG5 un pare-feu qui bloquerait un port de gestion est refusé', () => {
    const { regles } = compileFirewall(
      {
        machine: 'a',
        politique_defaut: 'autoriser',
        regles: [{ sens: 'entrant', protocole: 'tcp', port: 22, action: 'bloquer' }],
      },
      refs(base),
    );
    expect(
      regles.every((rule) =>
        protectsManagement(rule, { cidrs: ['10.20.0.0/16'], ports: [22, 443] }),
      ),
    ).toBe(false);
  });
});
describe('CU6 · limitation de débit', () => {
  it('CU6 produit un meter borné et des règles meter + NORMAL dans les sens demandés', () => {
    const both = compileRateLimit(
      { machine: 'a', debit_max_kbps: 1000, sens: 'les_deux', meter_id: 3 },
      refs(base),
    );
    expect(both.meters).toEqual([{ switch_id: S(1), meter_id: 3, rate_kbps: 1000, burst_kb: 125 }]);
    expect(both.regles).toHaveLength(2);
    for (const rule of both.regles) expect(rule.actions[0]).toEqual({ type: 'meter', meter_id: 3 });
    expect(
      compileRateLimit(
        { machine: 'a', debit_max_kbps: 1000, sens: 'entrant', meter_id: 1 },
        refs(base),
      ).regles,
    ).toHaveLength(1);
    expect(() =>
      compileRateLimit(
        { machine: 'a', debit_max_kbps: 10, sens: 'entrant', meter_id: 1 },
        refs(base),
      ),
    ).toThrow();
    // la limitation ne coupe aucune communication
    expect(allowed(withRules(both.regles), 'a', 'b')).toBe(true);
  });
});
