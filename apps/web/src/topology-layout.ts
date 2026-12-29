/** Mise en page et conversion de la topologie vers React Flow (fonctions pures, testées). */
export type TopoSwitch = {
  id: string;
  nom: string;
  dpid?: string;
  etat: string;
  statut_sync?: string;
  ui_position?: { x: number; y: number } | null;
};
export type TopoMachine = {
  id: string;
  nom: string;
  switch_id?: string | null;
  ip?: string;
  etat: string;
  statut_sync?: string;
  ui_position?: { x: number; y: number } | null;
  vcpu?: number;
  memoire_mo?: number;
};
export type TopoLink = {
  id: string;
  etat: string;
  statut_sync?: string;
  a_id?: string;
  b_id?: string;
};
export type TopoInput = { switches: TopoSwitch[]; machines: TopoMachine[]; liens: TopoLink[] };
export type Point = { x: number; y: number };

/** Encombrement d'un équipement sur la carte (icône et étiquette). */
export const NODE_SIZE = { width: 124, height: 138 };
const SWITCH_GAP = 300;
const MACHINE_GAP = 146;
const ROW_STEP = 158;
const ROW_Y = { switch: 40, machine: 260 };

/** Trois gabarits de machine : de simples préréglages de ressources, modifiables avant et après la création. */
export type MachineModel = 'poste' | 'ordinateur' | 'serveur';
export const MODELS: Record<
  MachineModel,
  {
    label: string;
    hint: string;
    vcpu: number;
    memoire_mo: number;
    disque_go: number;
    prefix: string;
  }
> = {
  poste: {
    label: 'Poste léger',
    hint: '1 vCPU · 1 Go',
    vcpu: 1,
    memoire_mo: 1024,
    disque_go: 10,
    prefix: 'poste',
  },
  ordinateur: {
    label: 'Ordinateur',
    hint: '2 vCPU · 2 Go',
    vcpu: 2,
    memoire_mo: 2048,
    disque_go: 20,
    prefix: 'pc',
  },
  serveur: {
    label: 'Serveur',
    hint: '4 vCPU · 4 Go',
    vcpu: 4,
    memoire_mo: 4096,
    disque_go: 40,
    prefix: 'srv',
  },
};
/** L'icône suit les ressources réelles de la machine. */
export const machineModel = (vcpu = 2, memoire = 2048): MachineModel =>
  vcpu >= 4 || memoire >= 4096 ? 'serveur' : vcpu <= 1 && memoire <= 1024 ? 'poste' : 'ordinateur';

/** Premier nom libre : s1, s2… */
export function nextName(prefix: string, used: string[]): string {
  const taken = new Set(used);
  let index = 1;
  while (taken.has(`${prefix}${index}`)) index += 1;
  return `${prefix}${index}`;
}
/** Switch le plus proche d'un point : proposé par défaut quand on dépose une machine. */
export function nearestSwitch(
  point: Point,
  nodes: Array<{ id: string; type?: string | undefined; position: Point }>,
): string | undefined {
  let best: { id: string; distance: number } | undefined;
  for (const node of nodes)
    if (node.type === 'switch') {
      const distance = Math.hypot(node.position.x - point.x, node.position.y - point.y);
      if (!best || distance < best.distance) best = { id: node.id, distance };
    }
  return best?.id;
}

/** Disposition en couches : les switchs en ligne (ordre du chaînage), les machines sous leur switch. */
export function autoLayout(topology: TopoInput): Map<string, Point> {
  const result = new Map<string, Point>();
  const adjacency = new Map<string, string[]>();
  for (const link of topology.liens)
    if (link.a_id && link.b_id) {
      adjacency.set(link.a_id, [...(adjacency.get(link.a_id) ?? []), link.b_id]);
      adjacency.set(link.b_id, [...(adjacency.get(link.b_id) ?? []), link.a_id]);
    }
  const ordered: string[] = [];
  const seen = new Set<string>();
  for (const sw of topology.switches) {
    if (seen.has(sw.id)) continue;
    const queue = [sw.id];
    seen.add(sw.id);
    while (queue.length) {
      const id = queue.shift()!;
      ordered.push(id);
      for (const next of adjacency.get(id) ?? [])
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
    }
  }
  let cursor = 0;
  for (const id of ordered) {
    const attached = topology.machines.filter((machine) => machine.switch_id === id);
    const columns = Math.min(3, Math.max(1, attached.length));
    const width = columns * MACHINE_GAP;
    result.set(id, { x: cursor + (width - MACHINE_GAP) / 2, y: ROW_Y.switch });
    attached.forEach((machine, index) =>
      result.set(machine.id, {
        x: cursor + (index % columns) * MACHINE_GAP,
        y: ROW_Y.machine + Math.floor(index / columns) * ROW_STEP,
      }),
    );
    cursor += Math.max(width, SWITCH_GAP);
  }
  let orphan = 0;
  for (const machine of topology.machines)
    if (!result.has(machine.id))
      result.set(machine.id, { x: orphan++ * MACHINE_GAP, y: ROW_Y.machine + 400 });
  return result;
}

export type FlowNode = {
  id: string;
  type: 'switch' | 'machine';
  position: Point;
  data: { nom: string; etat: string; sync?: string; ip?: string; model?: MachineModel };
};
export type FlowEdge = {
  id: string;
  source: string;
  target: string;
  kind: 'lien' | 'machine';
  etat: string;
  sync?: string;
};
export const edgeColor = (etat: string, sync?: string): string =>
  sync === 'ecart'
    ? 'var(--warn)'
    : etat === 'actif' || etat === 'demarree'
      ? 'var(--ok)'
      : etat === 'arretee' || etat === 'creee'
        ? 'var(--idle)'
        : 'var(--danger)';

/** Place libre la plus proche d'un point, pour ne jamais poser un équipement sur un autre. */
export function freeSpot(point: Point, nodes: Array<{ position: Point }>): Point {
  const free = (p: Point): boolean =>
    nodes.every(
      (n) =>
        Math.abs(n.position.x - p.x) >= NODE_SIZE.width ||
        Math.abs(n.position.y - p.y) >= NODE_SIZE.height,
    );
  for (let radius = 0; radius <= 1200; radius += 24)
    for (let step = 0; step < 16; step += 1) {
      const angle = (step * Math.PI) / 8;
      const candidate = {
        x: point.x + radius * Math.cos(angle),
        y: point.y + radius * Math.sin(angle),
      };
      if (free(candidate)) return candidate;
    }
  return point;
}
/** Écarte vers le bas les équipements qui se recouvrent (positions enregistrées avec un ancien affichage, par exemple). */
function separate(nodes: FlowNode[]): void {
  const done: FlowNode[] = [];
  for (const node of [...nodes].sort((a, b) => a.position.y - b.position.y)) {
    let hit: FlowNode | undefined;
    let guard = 0;
    while (
      guard++ < 200 &&
      (hit = done.find(
        (o) =>
          Math.abs(o.position.x - node.position.x) < NODE_SIZE.width - 14 &&
          Math.abs(o.position.y - node.position.y) < NODE_SIZE.height - 8,
      ))
    )
      node.position = { x: node.position.x, y: hit.position.y + NODE_SIZE.height };
    done.push(node);
  }
}
export function toFlow(topology: TopoInput): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const auto = autoLayout(topology);
  const position = (id: string, saved?: Point | null): Point =>
    saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)
      ? saved
      : (auto.get(id) ?? { x: 0, y: 0 });
  const nodes: FlowNode[] = [
    ...topology.switches.map(
      (sw): FlowNode => ({
        id: sw.id,
        type: 'switch',
        position: position(sw.id, sw.ui_position),
        data: { nom: sw.nom, etat: sw.etat, ...(sw.statut_sync ? { sync: sw.statut_sync } : {}) },
      }),
    ),
    ...topology.machines.map(
      (m): FlowNode => ({
        id: m.id,
        type: 'machine',
        position: position(m.id, m.ui_position),
        data: {
          nom: m.nom,
          etat: m.etat,
          ...(m.statut_sync ? { sync: m.statut_sync } : {}),
          ...(m.ip ? { ip: m.ip } : {}),
          model: machineModel(m.vcpu, m.memoire_mo),
        },
      }),
    ),
  ];
  separate(nodes);
  const known = new Set(nodes.map((n) => n.id));
  const edges: FlowEdge[] = [
    ...topology.liens
      .filter((l) => l.a_id && l.b_id && known.has(l.a_id) && known.has(l.b_id))
      .map(
        (l): FlowEdge => ({
          id: `lien:${l.id}`,
          source: l.a_id!,
          target: l.b_id!,
          kind: 'lien',
          etat: l.etat,
          ...(l.statut_sync ? { sync: l.statut_sync } : {}),
        }),
      ),
    ...topology.machines
      .filter((m) => m.switch_id && known.has(m.switch_id))
      .map(
        (m): FlowEdge => ({
          id: `machine:${m.id}`,
          source: m.switch_id!,
          target: m.id,
          kind: 'machine',
          etat: m.etat,
          ...(m.statut_sync ? { sync: m.statut_sync } : {}),
        }),
      ),
  ];
  return { nodes, edges };
}

export type ConnectDecision =
  | { action: 'lien'; a: string; b: string }
  | { action: 'rattacher'; machine: string; switchId: string }
  | { action: 'refus'; message: string };
/** Que faire quand l'utilisateur relie deux nœuds par glisser-déposer ? */
export function decideConnection(
  nodes: Array<{ id: string; type?: string | undefined }>,
  sourceId: string,
  targetId: string,
): ConnectDecision {
  const source = nodes.find((n) => n.id === sourceId);
  const target = nodes.find((n) => n.id === targetId);
  if (!source || !target || sourceId === targetId)
    return { action: 'refus', message: 'Choisissez deux éléments différents.' };
  if (source.type === 'switch' && target.type === 'switch')
    return { action: 'lien', a: sourceId, b: targetId };
  if (source.type === 'machine' && target.type === 'switch')
    return { action: 'rattacher', machine: sourceId, switchId: targetId };
  if (source.type === 'switch' && target.type === 'machine')
    return { action: 'rattacher', machine: targetId, switchId: sourceId };
  return {
    action: 'refus',
    message: 'Deux machines ne se relient pas directement : reliez chaque machine à un switch.',
  };
}
