import { describe, expect, it } from 'vitest';
import { checkNewLink, connected } from '../src/topology-rules.js';

describe('câblage de la topologie (CU4)', () => {
  const chain = [
    { a: 's1', b: 's2' },
    { a: 's2', b: 's3' },
  ];
  it('accepte un lien vers un switch isolé', () => {
    expect(checkNewLink(chain, 's3', 's4')).toEqual({ ok: true });
  });
  it('refuse un doublon, quel que soit le sens', () => {
    expect(checkNewLink(chain, 's2', 's1')).toMatchObject({ ok: false, code: 'LINK_EXISTS' });
  });
  it('refuse une boucle (chemin déjà existant)', () => {
    expect(checkNewLink(chain, 's1', 's3')).toMatchObject({
      ok: false,
      code: 'LINK_WOULD_CREATE_LOOP',
    });
  });
  it('refuse un lien d’un switch vers lui-même', () => {
    expect(checkNewLink([], 's1', 's1')).toMatchObject({ ok: false, code: 'LINK_SELF' });
  });
  it('connectivité de graphe', () => {
    expect(connected(chain, 's1', 's3')).toBe(true);
    expect(connected(chain, 's1', 's9')).toBe(false);
  });
});
