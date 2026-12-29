import { describe, expect, it } from 'vitest';
import {
  autoLayout,
  decideConnection,
  freeSpot,
  machineModel,
  nearestSwitch,
  nextName,
  NODE_SIZE,
  toFlow,
  type TopoInput,
} from './topology-layout.js';

const topo: TopoInput = {
  switches: [
    { id: 's1', nom: 's1', etat: 'actif' },
    { id: 's2', nom: 's2', etat: 'actif' },
    { id: 's3', nom: 's3', etat: 'deconnecte', ui_position: { x: 500, y: 9 } },
  ],
  machines: [
    { id: 'm1', nom: 'vm1', switch_id: 's1', etat: 'demarree' },
    { id: 'm2', nom: 'vm2', switch_id: 's1', etat: 'arretee' },
    { id: 'm3', nom: 'vm3', switch_id: 's2', etat: 'demarree' },
    { id: 'm4', nom: 'vm4', etat: 'creee' },
  ],
  liens: [{ id: 'l1', etat: 'actif', a_id: 's1', b_id: 's2' }],
};
describe('mise en page de la topologie (CU4)', () => {
  it('place chaque nœud, sans chevauchement entre machines d’un même switch', () => {
    const layout = autoLayout(topo);
    for (const id of ['s1', 's2', 's3', 'm1', 'm2', 'm3', 'm4'])
      expect(layout.has(id), id).toBe(true);
    expect(layout.get('m1')!.x).not.toBe(layout.get('m2')!.x);
    const points = [...layout.values()].map((p) => `${p.x},${p.y}`);
    expect(new Set(points).size).toBe(points.length);
  });
  it('conserve les positions enregistrées et crée les arêtes lien/machine', () => {
    const { nodes, edges } = toFlow(topo);
    expect(nodes.find((n) => n.id === 's3')!.position).toEqual({ x: 500, y: 9 });
    expect(edges.filter((e) => e.kind === 'lien')).toHaveLength(1);
    expect(
      edges
        .filter((e) => e.kind === 'machine')
        .map((e) => e.target)
        .sort(),
    ).toEqual(['m1', 'm2', 'm3']);
  });
  it('décide de l’action d’un câblage glisser-déposer', () => {
    const nodes = toFlow(topo).nodes;
    expect(decideConnection(nodes, 's1', 's3')).toEqual({ action: 'lien', a: 's1', b: 's3' });
    expect(decideConnection(nodes, 'm4', 's2')).toEqual({
      action: 'rattacher',
      machine: 'm4',
      switchId: 's2',
    });
    expect(decideConnection(nodes, 's2', 'm4')).toEqual({
      action: 'rattacher',
      machine: 'm4',
      switchId: 's2',
    });
    expect(decideConnection(nodes, 'm1', 'm2').action).toBe('refus');
    expect(decideConnection(nodes, 's1', 's1').action).toBe('refus');
  });
  it('écarte les équipements enregistrés au même endroit', () => {
    const spot = { ui_position: { x: 10, y: 10 } };
    const { nodes } = toFlow({
      switches: [],
      liens: [],
      machines: ['a', 'b', 'c'].map((id) => ({ id, nom: id, etat: 'demarree', ...spot })),
    });
    expect(nodes.map((n) => n.position.y).sort((a, b) => a - b)).toEqual([
      10,
      10 + NODE_SIZE.height,
      10 + 2 * NODE_SIZE.height,
    ]);
  });
  it('ne superpose aucun équipement', () => {
    const points = [
      ...autoLayout({
        ...topo,
        machines: Array.from({ length: 7 }, (_, i) => ({
          id: `x${i}`,
          nom: `x${i}`,
          switch_id: 's1',
          etat: 'demarree',
        })),
      }).values(),
    ];
    for (const [i, a] of points.entries())
      for (const b of points.slice(i + 1))
        expect(
          Math.abs(a.x - b.x) >= NODE_SIZE.width || Math.abs(a.y - b.y) >= NODE_SIZE.height,
        ).toBe(true);
  });
  it('trouve la place libre la plus proche', () => {
    const occupied = [{ position: { x: 0, y: 0 } }];
    expect(freeSpot({ x: 500, y: 0 }, occupied)).toEqual({ x: 500, y: 0 });
    const spot = freeSpot({ x: 10, y: 10 }, occupied);
    expect(Math.hypot(spot.x - 10, spot.y - 10)).toBeLessThan(160);
    expect(Math.abs(spot.x) >= NODE_SIZE.width || Math.abs(spot.y) >= NODE_SIZE.height).toBe(true);
  });
  it('propose un nom libre, le switch le plus proche et le gabarit qui correspond aux ressources', () => {
    expect(nextName('s', ['s1', 's2', 's4'])).toBe('s3');
    expect(nearestSwitch({ x: 490, y: 0 }, toFlow(topo).nodes)).toBe('s3');
    expect(nearestSwitch({ x: 0, y: 0 }, [])).toBeUndefined();
    expect([
      machineModel(1, 1024),
      machineModel(2, 2048),
      machineModel(4, 4096),
      machineModel(),
    ]).toEqual(['poste', 'ordinateur', 'serveur', 'ordinateur']);
  });
});
