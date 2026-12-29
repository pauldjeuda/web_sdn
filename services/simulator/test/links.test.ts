import { describe, expect, it } from 'vitest';
import { createState, listLinks } from '../src/state.js';

describe('simulateur · liens inter-switchs', () => {
  it('expose les deux liens s1–s2 et s2–s3 (régression : comparaison nom de switch / nom de port)', () => {
    const links = listLinks(createState());
    expect(links).toHaveLength(2);
    expect(links.map((link) => `${link.src.dpid}>${link.dst.dpid}`).sort()).toEqual([
      '0000000000000001>0000000000000002',
      '0000000000000002>0000000000000003',
    ]);
    expect(links.every((link) => link.state === 'up')).toBe(true);
  });

  it('passe un lien à « down » quand un de ses ports est en panne', () => {
    const state = createState();
    const port = state.bridges.get('s1')?.ports.find((item) => item.name === 'p-s1-s2');
    if (port) port.state = 'down';
    expect(listLinks(state).find((link) => link.src.dpid === '0000000000000001')?.state).toBe(
      'down',
    );
  });
});
