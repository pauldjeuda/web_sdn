import { describe, expect, it } from 'vitest';
import {
  ACTIVE_STATUSES,
  OPERATION_STATUSES,
  TERMINAL_STATUSES,
  assertTransition,
  canTransition,
} from '../src/operation-states.js';

describe('machine d’états des opérations (cahier §6.6)', () => {
  it('RG8 les chemins nominaux sont autorisés', () => {
    const nominal = [
      'en_attente',
      'validation',
      'application',
      'verification',
      'appliquee',
    ] as const;
    for (let i = 0; i < nominal.length - 1; i++)
      expect(canTransition(nominal[i]!, nominal[i + 1]!)).toBe(true);
  });
  it('RG7 un échec d’application ou de vérification passe par le retour arrière puis annulée, ou échec', () => {
    expect(canTransition('application', 'retour_arriere')).toBe(true);
    expect(canTransition('verification', 'retour_arriere')).toBe(true);
    expect(canTransition('retour_arriere', 'annulee')).toBe(true);
    expect(canTransition('retour_arriere', 'echec')).toBe(true);
  });
  it('une opération refusée en validation ne passe jamais par l’application', () => {
    expect(canTransition('validation', 'refusee')).toBe(true);
    expect(canTransition('validation', 'application')).toBe(true);
    expect(canTransition('refusee', 'application')).toBe(false);
  });
  it('aucune transition ne sort d’un état terminal et les sauts sont refusés', () => {
    for (const terminal of TERMINAL_STATUSES)
      for (const next of OPERATION_STATUSES) expect(canTransition(terminal, next)).toBe(false);
    expect(canTransition('en_attente', 'appliquee')).toBe(false);
    expect(() => assertTransition('appliquee', 'application')).toThrow();
    expect(() => assertTransition('en_attente', 'validation')).not.toThrow();
  });
  it('actifs et terminaux partitionnent tous les statuts', () => {
    expect([...ACTIVE_STATUSES, ...TERMINAL_STATUSES].sort()).toEqual(
      [...OPERATION_STATUSES].sort(),
    );
  });
});
