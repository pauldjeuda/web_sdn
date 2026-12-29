import { describe, expect, it } from 'vitest';
import { removesLastAdmin } from '../src/account-rules.js';

describe('CU9 dernier administrateur', () => {
  const admin = { role: 'administrateur', etat: 'actif' } as const;
  it('CU9 refuse de rétrograder, désactiver ou supprimer le dernier administrateur actif', () => {
    expect(removesLastAdmin(admin, { role: 'operateur' }, 1)).toBe(true);
    expect(removesLastAdmin(admin, { etat: 'desactive' }, 1)).toBe(true);
    expect(removesLastAdmin(admin, { etat: 'supprime' }, 1)).toBe(true);
  });
  it('CU9 autorise ces changements tant qu’un autre administrateur actif existe', () => {
    expect(removesLastAdmin(admin, { role: 'operateur' }, 2)).toBe(false);
    expect(removesLastAdmin(admin, { etat: 'supprime' }, 2)).toBe(false);
  });
  it('CU9 ne bloque ni les changements neutres ni les comptes qui ne sont pas administrateurs actifs', () => {
    expect(removesLastAdmin(admin, { role: 'administrateur' }, 1)).toBe(false);
    expect(removesLastAdmin(admin, { etat: 'actif' }, 1)).toBe(false);
    expect(removesLastAdmin({ role: 'operateur', etat: 'actif' }, { etat: 'supprime' }, 1)).toBe(
      false,
    );
    expect(
      removesLastAdmin({ role: 'administrateur', etat: 'desactive' }, { etat: 'supprime' }, 1),
    ).toBe(false);
  });
});
