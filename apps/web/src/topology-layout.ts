/** Mise en page et conversion de la topologie vers React Flow (fonctions pures, testées). */
export type TopoSwitch = { id: string; nom: string; dpid?: string; etat: string; statut_sync?: string; ui_position?: { x: number; y: number } | null };
export type TopoMachine = { id: string; nom: string; switch_id?: string | null; ip?: string; etat: string; statut_sync?: string; ui_position?: { x: number; y: number } | null };
export type TopoLink = { id: string; etat: string; statut_sync?: string; a_id?: string; b_id?: string };
export type TopoInput = { switches: TopoSwitch[]; machines: TopoMachine[]; liens: TopoLink[] };
export type Point = { x: number; y: number };

const SWITCH_GAP = 280; const MACHINE_GAP = 190; const ROW_STEP = 80; const ROW_Y = { switch: 40, machine: 260 };

/** Disposition en couches : les switchs en ligne (ordre du chaînage), les machines sous leur switch. */
export function autoLayout(topology: TopoInput): Map<string, Point> {
  const result = new Map<string, Point>();
  const adjacency = new Map<string, string[]>();
  for (const link of topology.liens) if (link.a_id && link.b_id) { adjacency.set(link.a_id, [...(adjacency.get(link.a_id) ?? []), link.b_id]); adjacency.set(link.b_id, [...(adjacency.get(link.b_id) ?? []), link.a_id]); }
  const ordered: string[] = []; const seen = new Set<string>();
  for (const sw of topology.switches) {
    if (seen.has(sw.id)) continue;
    const queue = [sw.id]; seen.add(sw.id);
    while (queue.length) { const id = queue.shift()!; ordered.push(id); for (const next of adjacency.get(id) ?? []) if (!seen.has(next)) { seen.add(next); queue.push(next); } }
  }
  let cursor = 0;
  for (const id of ordered) {
    const attached = topology.machines.filter((machine) => machine.switch_id === id);
    const columns = Math.min(2, Math.max(1, attached.length));
    const width = columns * MACHINE_GAP;
    result.set(id, { x: cursor + width / 2 - 80, y: ROW_Y.switch });
    attached.forEach((machine, index) => result.set(machine.id, { x: cursor + (index % columns) * MACHINE_GAP, y: ROW_Y.machine + Math.floor(index / columns) * ROW_STEP }));
    cursor += Math.max(width, SWITCH_GAP);
  }
  let orphan = 0;
  for (const machine of topology.machines) if (!result.has(machine.id)) result.set(machine.id, { x: orphan++ * MACHINE_GAP, y: ROW_Y.machine + 400 });
  return result;
}

export type FlowNode = { id: string; type: 'switch' | 'machine'; position: Point; data: { nom: string; etat: string; sync?: string; ip?: string } };
export type FlowEdge = { id: string; source: string; target: string; kind: 'lien' | 'machine'; etat: string; sync?: string };
export const edgeColor = (etat: string, sync?: string): string => sync === 'ecart' ? 'var(--warning, #b45309)' : etat === 'actif' || etat === 'demarree' ? 'var(--success, #15803d)' : etat === 'arretee' || etat === 'creee' ? 'var(--muted, #6b7280)' : 'var(--danger, #b91c1c)';

export function toFlow(topology: TopoInput): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const auto = autoLayout(topology);
  const position = (id: string, saved?: Point | null): Point => saved && Number.isFinite(saved.x) && Number.isFinite(saved.y) ? saved : auto.get(id) ?? { x: 0, y: 0 };
  const nodes: FlowNode[] = [
    ...topology.switches.map((sw): FlowNode => ({ id: sw.id, type: 'switch', position: position(sw.id, sw.ui_position), data: { nom: sw.nom, etat: sw.etat, ...(sw.statut_sync ? { sync: sw.statut_sync } : {}) } })),
    ...topology.machines.map((m): FlowNode => ({ id: m.id, type: 'machine', position: position(m.id, m.ui_position), data: { nom: m.nom, etat: m.etat, ...(m.statut_sync ? { sync: m.statut_sync } : {}), ...(m.ip ? { ip: m.ip } : {}) } })),
  ];
  const known = new Set(nodes.map((n) => n.id));
  const edges: FlowEdge[] = [
    ...topology.liens.filter((l) => l.a_id && l.b_id && known.has(l.a_id) && known.has(l.b_id)).map((l): FlowEdge => ({ id: `lien:${l.id}`, source: l.a_id!, target: l.b_id!, kind: 'lien', etat: l.etat, ...(l.statut_sync ? { sync: l.statut_sync } : {}) })),
    ...topology.machines.filter((m) => m.switch_id && known.has(m.switch_id)).map((m): FlowEdge => ({ id: `machine:${m.id}`, source: m.switch_id!, target: m.id, kind: 'machine', etat: m.etat, ...(m.statut_sync ? { sync: m.statut_sync } : {}) })),
  ];
  return { nodes, edges };
}

export type ConnectDecision = { action: 'lien'; a: string; b: string } | { action: 'rattacher'; machine: string; switchId: string } | { action: 'refus'; message: string };
/** Que faire quand l'utilisateur relie deux nœuds par glisser-déposer ? */
export function decideConnection(nodes: Array<{ id: string; type?: string | undefined }>, sourceId: string, targetId: string): ConnectDecision {
  const source = nodes.find((n) => n.id === sourceId); const target = nodes.find((n) => n.id === targetId);
  if (!source || !target || sourceId === targetId) return { action: 'refus', message: 'Choisissez deux éléments différents.' };
  if (source.type === 'switch' && target.type === 'switch') return { action: 'lien', a: sourceId, b: targetId };
  if (source.type === 'machine' && target.type === 'switch') return { action: 'rattacher', machine: sourceId, switchId: targetId };
  if (source.type === 'switch' && target.type === 'machine') return { action: 'rattacher', machine: targetId, switchId: sourceId };
  return { action: 'refus', message: 'Deux machines ne se relient pas directement : reliez chaque machine à un switch.' };
}
