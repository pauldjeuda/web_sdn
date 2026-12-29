import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Background,
  BaseEdge,
  ConnectionMode,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useInternalNode,
  useNodesInitialized,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './topology.css';
import { Cable, LayoutGrid, Play, Square, SquareTerminal, Trash2, Unplug, X } from 'lucide-react';
import { DeviceIcon, type DeviceKind, type DeviceState } from './DeviceIcon';
import { send, waitOperation } from './http';
import { MachineConsole } from './MachineConsole';
import {
  autoLayout,
  decideConnection,
  edgeColor,
  freeSpot,
  machineModel,
  MODELS,
  nearestSwitch,
  nextName,
  NODE_SIZE,
  toFlow,
  type FlowNode,
  type MachineModel,
  type Point,
  type TopoInput,
} from './topology-layout';

type Role = 'observateur' | 'operateur' | 'administrateur';
export type EditorTopology = Omit<TopoInput, 'switches' | 'machines' | 'liens'> & {
  hotes: Array<{ id: string; nom: string }>;
  switches: Array<TopoInput['switches'][number] & { nombre_regles?: number }>;
  machines: Array<TopoInput['machines'][number] & { mac?: string; disque_go?: number }>;
  liens: Array<TopoInput['liens'][number] & { debit_mbps?: number | null }>;
};
type Machine = EditorTopology['machines'][number];
type Switch = EditorTopology['switches'][number];
type NodeData = FlowNode['data'] & Record<string, unknown>;
type Selection = { type: 'switch' | 'machine' | 'lien'; id: string };
type PaletteKind = 'switch' | MachineModel;
type Draft = {
  kind: PaletteKind;
  position: Point;
  nom: string;
  switch_id: string;
  vcpu: number;
  memoire_mo: number;
  disque_go: number;
};
type Task = { kind: 'cours' | 'ok' | 'erreur'; text: string };

const stateLabel: Record<string, string> = {
  actif: 'Connecté',
  deconnecte: 'Déconnecté',
  en_panne: 'Coupé',
  demarree: 'Démarrée',
  arretee: 'Arrêtée',
  creee: 'En création',
  erreur: 'En erreur',
};
const ledOf = (etat: string, sync?: string): DeviceState =>
  sync === 'ecart'
    ? 'error'
    : etat === 'actif' || etat === 'demarree'
      ? 'on'
      : etat === 'arretee' || etat === 'creee'
        ? 'off'
        : 'error';
const syncLabel = (sync?: string): string =>
  sync === 'ecart'
    ? 'La réalité ne correspond pas à ce qui est demandé. Voir « Supervision » pour corriger.'
    : sync === 'erreur'
      ? 'La dernière modification a échoué.'
      : sync === 'a_appliquer'
        ? 'Modification en cours d’application.'
        : '';
const memoryLabel = (mo?: number): string =>
  mo ? `${(mo / 1024).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Go` : '—';
const DND = 'application/x-sdn-equipement';
/** Centre de l'icône dans le nœud : les câbles y aboutissent. */
const HUB = { x: NODE_SIZE.width / 2, y: 50 };

/** Marges de cadrage : la carte ne passe ni sous les outils ni sous la mini-carte. */
const FIT = {
  padding: { top: '24px', right: '184px', bottom: '24px', left: '64px' },
  maxZoom: 1,
} as const;

const MapContext = createContext<{ canEdit: boolean; cableFrom: string | null; cabling: boolean }>({
  canEdit: false,
  cableFrom: null,
  cabling: false,
});

function DeviceNode({ id, type, data, selected }: NodeProps<Node<NodeData>>): React.JSX.Element {
  const { canEdit, cableFrom } = useContext(MapContext);
  const kind: DeviceKind = type === 'switch' ? 'switch' : (data.model ?? 'ordinateur');
  return (
    <div
      className={`device state-${data.etat} ${selected ? 'is-selected' : ''} ${cableFrom === id ? 'is-plugged' : ''}`}
      role="group"
      aria-label={`${type === 'switch' ? 'Switch' : 'Machine'} ${data.nom}, ${stateLabel[data.etat] ?? data.etat}`}
    >
      <Handle
        type="target"
        position={Position.Top}
        id="t"
        className="hub"
        isConnectableStart={false}
      />
      <DeviceIcon kind={kind} state={ledOf(data.etat, data.sync)} />
      <span className="device-label">
        <i className={`led led-${ledOf(data.etat, data.sync)}`} />
        {data.nom}
      </span>
      <small>
        {type === 'switch'
          ? (stateLabel[data.etat] ?? data.etat)
          : (data.ip ?? stateLabel[data.etat])}
      </small>
      <Handle
        type="source"
        position={Position.Right}
        id="s"
        className={`plug ${canEdit ? '' : 'is-hidden'}`}
        title="Tirer un câble"
      />
      {data.sync === 'ecart' && (
        <span className="device-drift" title="Écart entre le réseau demandé et le réseau réel">
          Écart
        </span>
      )}
    </div>
  );
}
function DraftNode({ data }: NodeProps<Node<NodeData>>): React.JSX.Element {
  return (
    <div className="device is-draft">
      <Handle type="target" position={Position.Top} id="t" className="hub" />
      <DeviceIcon kind={(data.kind as DeviceKind | undefined) ?? 'switch'} state="off" />
      <span className="device-label">{data.nom || 'Sans nom'}</span>
      <small>À configurer</small>
    </div>
  );
}
const nodeTypes = { switch: DeviceNode, machine: DeviceNode, draft: DraftNode };

/** Câble droit de centre à centre, comme sur un plan de réseau ; les voyants d'extrémité donnent l'état. */
function CableEdge({
  id,
  source,
  target,
  selected,
  data,
}: EdgeProps<Edge<{ color: string; trunk: boolean; label: string }>>): React.JSX.Element | null {
  const a = useInternalNode(source);
  const b = useInternalNode(target);
  if (!a || !b || !data) return null;
  const from = {
    x: a.internals.positionAbsolute.x + HUB.x,
    y: a.internals.positionAbsolute.y + HUB.y,
  };
  const to = {
    x: b.internals.positionAbsolute.x + HUB.x,
    y: b.internals.positionAbsolute.y + HUB.y,
  };
  const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
  const reach = Math.min(74, length * 0.32) / length;
  const at = (t: number): Point => ({
    x: from.x + (to.x - from.x) * t,
    y: from.y + (to.y - from.y) * t,
  });
  const first = at(reach);
  const last = at(1 - reach);
  const middle = at(0.5);
  return (
    <g className={`cable ${selected ? 'is-selected' : ''}`}>
      <BaseEdge
        id={id}
        path={`M ${from.x} ${from.y} L ${to.x} ${to.y}`}
        interactionWidth={26}
        style={{
          stroke: 'var(--cable)',
          strokeWidth: data.trunk ? 6 : 3.5,
          strokeLinecap: 'round',
        }}
      />
      {[first, last].map((point, index) => (
        <circle
          key={index}
          cx={point.x}
          cy={point.y}
          r="5"
          fill={data.color}
          stroke="var(--map)"
          strokeWidth="2"
        />
      ))}
      {data.label && (
        <text x={middle.x} y={middle.y - 9} textAnchor="middle" className="cable-label">
          {data.label}
        </text>
      )}
    </g>
  );
}
const edgeTypes = { cable: CableEdge };

const PALETTE: Array<{ kind: PaletteKind; label: string; hint: string }> = [
  { kind: 'switch', label: 'Switch', hint: 'OpenFlow 1.3' },
  ...(Object.entries(MODELS) as Array<[MachineModel, (typeof MODELS)[MachineModel]]>).map(
    ([kind, model]) => ({ kind, label: model.label, hint: model.hint }),
  ),
];

function Editor({
  topology,
  role,
  onChanged,
}: {
  topology: EditorTopology;
  role: Role;
  onChanged: () => void;
}): React.JSX.Element {
  const canEdit = role !== 'observateur';
  const reactFlow = useReactFlow();
  const flow = useMemo(() => toFlow(topology), [topology]);
  const toEdges = useCallback(
    (edges: typeof flow.edges): Edge[] =>
      edges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        type: 'cable',
        data: {
          color: edgeColor(e.etat, e.sync),
          trunk: e.kind === 'lien',
          label: e.kind === 'lien' && e.etat !== 'actif' ? 'Coupé' : '',
        },
      })),
    [],
  );
  const [nodes, setNodes, onNodesChange] = useNodesState<Node<NodeData>>(
    flow.nodes as Array<Node<NodeData>>,
  );
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(toEdges(flow.edges));
  const [selected, setSelected] = useState<Selection | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [cabling, setCabling] = useState(false);
  const [cableFrom, setCableFrom] = useState<string | null>(null);
  const [task, setTask] = useState<Task | null>(null);
  const [consoleFor, setConsoleFor] = useState<{ id: string; nom: string } | null>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const placed = useRef(new Map<string, Point>());
  const fitted = useRef(false);
  const busy = task?.kind === 'cours';

  // Cadrage initial uniquement : la vue ne bouge plus ensuite sous la souris.
  const measured = useNodesInitialized();
  useEffect(() => {
    if (!measured || fitted.current || !nodes.length) return;
    fitted.current = true;
    void reactFlow.fitView(FIT);
  }, [measured, nodes.length, reactFlow]);

  // Resynchronise la carte avec le serveur : les équipements présents gardent leur place, seul leur contenu change.
  useEffect(() => {
    if (dragging.current) return;
    setNodes((current) => {
      const previous = new Map(current.map((node) => [node.id, node]));
      return (flow.nodes as Array<Node<NodeData>>).map((node) => {
        const existing = previous.get(node.id);
        const spot = placed.current.get(node.id);
        if (!existing) return spot ? { ...node, position: spot } : node;
        return JSON.stringify(existing.data) === JSON.stringify(node.data)
          ? existing
          : { ...existing, data: node.data };
      });
    });
    setEdges(toEdges(flow.edges));
  }, [flow, setNodes, setEdges, toEdges]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setCabling(false);
        setCableFrom(null);
        setDraft(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const nameOf = (id: string): string =>
    topology.switches.find((s) => s.id === id)?.nom ??
    topology.machines.find((m) => m.id === id)?.nom ??
    '';
  const fail = (error: unknown): void =>
    setTask({
      kind: 'erreur',
      text: error instanceof Error ? error.message : 'La requête a échoué.',
    });
  /** Enchaîne des étapes ; chacune attend que le réseau l'ait réellement appliquée. */
  const run = async (
    steps: Array<{ text: string; call: () => Promise<{ operation_id: string }> }>,
    done: string,
  ): Promise<boolean> => {
    try {
      for (const step of steps) {
        setTask({ kind: 'cours', text: step.text });
        const { operation_id } = await step.call();
        onChanged();
        await waitOperation(operation_id);
      }
      setTask({ kind: 'ok', text: done });
      return true;
    } catch (error) {
      fail(error);
      return false;
    } finally {
      onChanged();
    }
  };
  const savePositions = (
    items: Array<{ id: string; type: 'switch' | 'machine'; x: number; y: number }>,
  ): Promise<unknown> =>
    canEdit && items.length
      ? send('PUT', '/topology/positions', { items }).catch(fail)
      : Promise.resolve();

  const attach = (machine: Machine, switchId: string): void => {
    const target = nameOf(switchId);
    if (machine.switch_id === switchId)
      return setTask({ kind: 'erreur', text: `${machine.nom} est déjà branchée sur ${target}.` });
    const move = {
      text: `Branchement de ${machine.nom} sur ${target}…`,
      call: () =>
        send<{ operation_id: string }>('POST', `/topology/machines/${machine.id}/attach`, {
          switch_id: switchId,
        }),
    };
    if (machine.etat !== 'demarree')
      return void run([move], `${machine.nom} est branchée sur ${target}.`);
    if (
      !window.confirm(
        `${machine.nom} est démarrée. L’arrêter, la brancher sur ${target}, puis la redémarrer ?`,
      )
    )
      return;
    void run(
      [
        {
          text: `Arrêt de ${machine.nom}…`,
          call: () => send('POST', `/topology/machines/${machine.id}/stop`, {}),
        },
        move,
        {
          text: `Redémarrage de ${machine.nom}…`,
          call: () => send('POST', `/topology/machines/${machine.id}/start`, {}),
        },
      ],
      `${machine.nom} est branchée sur ${target} et redémarrée.`,
    );
  };
  const connect = (a: string, b: string): void => {
    if (!canEdit) return;
    if (busy)
      return setTask({
        kind: 'erreur',
        text: 'Une action est déjà en cours : attendez qu’elle se termine.',
      });
    const decision = decideConnection(nodes, a, b);
    if (decision.action === 'refus') return setTask({ kind: 'erreur', text: decision.message });
    if (decision.action === 'lien')
      return void run(
        [
          {
            text: `Câblage de ${nameOf(a)} et ${nameOf(b)}…`,
            call: () => send('POST', '/topology/links', { a_id: decision.a, b_id: decision.b }),
          },
        ],
        `${nameOf(a)} et ${nameOf(b)} sont reliés.`,
      );
    const machine = topology.machines.find((m) => m.id === decision.machine);
    if (machine) attach(machine, decision.switchId);
  };
  const onNode = (id: string, type: string | undefined): void => {
    if (type === 'draft') return;
    if (cabling) {
      if (!cableFrom) return setCableFrom(id);
      if (cableFrom !== id) connect(cableFrom, id);
      setCableFrom(null);
      setCabling(false);
      return;
    }
    setDraft(null);
    setTask((current) => (current?.kind === 'cours' ? current : null));
    setSelected({ type: type === 'switch' ? 'switch' : 'machine', id });
  };

  const place = (kind: PaletteKind, center: Point): void => {
    const position = freeSpot(
      { x: center.x - NODE_SIZE.width / 2, y: center.y - NODE_SIZE.height / 2 },
      nodes,
    );
    const switch_id = nearestSwitch(position, nodes) ?? '';
    if (kind !== 'switch' && !switch_id)
      return setTask({
        kind: 'erreur',
        text: 'Ajoutez d’abord un switch : une machine se branche toujours sur un switch.',
      });
    const used = [...topology.switches, ...topology.machines].map((item) => item.nom);
    const model = MODELS[kind === 'switch' ? 'ordinateur' : kind];
    setTask(null);
    setSelected(null);
    setCabling(false);
    setCableFrom(null);
    setDraft({
      kind,
      position,
      nom: nextName(kind === 'switch' ? 's' : model.prefix, used),
      switch_id,
      vcpu: model.vcpu,
      memoire_mo: model.memoire_mo,
      disque_go: model.disque_go,
    });
  };
  const placeAtCenter = (kind: PaletteKind): void => {
    const box = canvas.current?.getBoundingClientRect();
    if (box)
      place(
        kind,
        reactFlow.screenToFlowPosition({
          x: box.left + box.width / 2,
          y: box.top + box.height / 2,
        }),
      );
  };
  const create = async (item: Draft): Promise<void> => {
    const hote_id = topology.hotes[0]?.id ?? '';
    const type = item.kind === 'switch' ? ('switch' as const) : ('machine' as const);
    let id = '';
    const ok = await run(
      [
        {
          text: `Création de ${item.nom}…`,
          call: async () => {
            const reply = await send<{
              operation_id: string;
              switch_id?: string;
              machine_id?: string;
            }>(
              'POST',
              type === 'switch' ? '/topology/switches' : '/topology/machines',
              type === 'switch'
                ? { hote_id, nom: item.nom }
                : {
                    hote_id,
                    switch_id: item.switch_id,
                    nom: item.nom,
                    vcpu: item.vcpu,
                    memoire_mo: item.memoire_mo,
                    disque_go: item.disque_go,
                    image: 'debian-12',
                  },
            );
            id = reply.switch_id ?? reply.machine_id ?? '';
            placed.current.set(id, item.position);
            setDraft(null);
            await savePositions([{ id, type, ...item.position }]);
            return reply;
          },
        },
      ],
      type === 'switch'
        ? `${item.nom} est en place. Reliez-le avec l’outil Câble.`
        : `${item.nom} est démarrée et branchée sur ${nameOf(item.switch_id)}.`,
    );
    if (ok) setSelected({ type, id });
  };
  const remove = (what: string, path: string, question: string): void => {
    if (window.confirm(question))
      void run(
        [{ text: `Suppression de ${what}…`, call: () => send('DELETE', path) }],
        `${what} : supprimé.`,
      ).then((ok) => {
        if (ok) setSelected(null);
      });
  };
  const layoutAll = (): void => {
    const layout = autoLayout(topology);
    setNodes((current) =>
      current.map((node) => ({ ...node, position: layout.get(node.id) ?? node.position })),
    );
    void savePositions(
      [...layout].map(([id, p]) => ({
        id,
        type: topology.switches.some((s) => s.id === id)
          ? ('switch' as const)
          : ('machine' as const),
        x: p.x,
        y: p.y,
      })),
    );
    setTimeout(() => {
      void reactFlow.fitView({ ...FIT, duration: 250 });
    }, 80);
  };

  const shown = useMemo(() => {
    const list: Array<Node<NodeData>> = nodes.map((node) => ({
      ...node,
      selected: selected?.id === node.id,
    }));
    if (draft)
      list.push({
        id: 'brouillon',
        type: 'draft',
        position: draft.position,
        draggable: false,
        connectable: false,
        selectable: false,
        ...NODE_SIZE,
        measured: NODE_SIZE,
        data: { nom: draft.nom, etat: 'creee', kind: draft.kind },
      });
    return list;
  }, [nodes, draft, selected]);
  const shownEdges = useMemo(() => {
    const list = edges.map((edge) => ({
      ...edge,
      selected: selected?.type === 'lien' && edge.id === `lien:${selected.id}`,
    }));
    if (draft && draft.kind !== 'switch' && draft.switch_id)
      list.push({
        id: 'cable-brouillon',
        source: draft.switch_id,
        target: 'brouillon',
        type: 'cable',
        selected: false,
        data: { color: 'var(--idle)', trunk: false, label: '' },
      });
    return list;
  }, [edges, draft, selected]);
  const sw =
    selected?.type === 'switch' ? topology.switches.find((s) => s.id === selected.id) : undefined;
  const machine =
    selected?.type === 'machine' ? topology.machines.find((m) => m.id === selected.id) : undefined;
  const link =
    selected?.type === 'lien' ? topology.liens.find((l) => l.id === selected.id) : undefined;
  const context = useMemo(() => ({ canEdit, cableFrom, cabling }), [canEdit, cableFrom, cabling]);
  const unlink = (id: string, a: string, b: string): void =>
    remove(`Câble ${a} ↔ ${b}`, `/topology/links/${id}`, `Débrancher ${a} et ${b} ?`);

  return (
    <div className="topology-editor">
      <div className={`map ${cabling ? 'is-cabling' : ''}`}>
        <div
          className="map-canvas"
          ref={canvas}
          aria-label="Carte du réseau"
          role="region"
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes(DND)) {
              event.preventDefault();
              event.dataTransfer.dropEffect = 'copy';
            }
          }}
          onDrop={(event) => {
            const kind = event.dataTransfer.getData(DND) as PaletteKind | '';
            if (!kind) return;
            event.preventDefault();
            place(kind, reactFlow.screenToFlowPosition({ x: event.clientX, y: event.clientY }));
          }}
          onKeyDown={(event) => {
            const id = (event.target as HTMLElement)
              .closest?.('.react-flow__node')
              ?.getAttribute('data-id');
            if (id && event.key === 'Enter') onNode(id, nodes.find((n) => n.id === id)?.type);
          }}
        >
          <MapContext.Provider value={context}>
            <ReactFlow
              nodes={shown}
              edges={shownEdges}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              connectionMode={ConnectionMode.Loose}
              zIndexMode="manual"
              elevateNodesOnSelect={false}
              connectionRadius={70}
              connectionLineStyle={{
                stroke: 'var(--yellow)',
                strokeWidth: 6,
                strokeLinecap: 'round',
              }}
              onConnect={(connection: Connection) => connect(connection.source, connection.target)}
              nodesDraggable={canEdit && !cabling}
              nodesConnectable={canEdit}
              minZoom={0.3}
              maxZoom={1.8}
              deleteKeyCode={null}
              onNodeDragStart={() => {
                dragging.current = true;
              }}
              onNodeDragStop={(_event, node) => {
                dragging.current = false;
                void savePositions([
                  {
                    id: node.id,
                    type: node.type === 'switch' ? 'switch' : 'machine',
                    x: node.position.x,
                    y: node.position.y,
                  },
                ]);
              }}
              onNodeClick={(_event, node) => onNode(node.id, node.type)}
              onEdgeClick={(_event, edge) => {
                if (cabling) return;
                setDraft(null);
                if (edge.id.startsWith('lien:'))
                  setSelected({ type: 'lien', id: edge.id.slice(5) });
                else if (edge.id.startsWith('machine:'))
                  setSelected({ type: 'machine', id: edge.id.slice(8) });
              }}
              onPaneClick={() => {
                setSelected(null);
                setCableFrom(null);
              }}
            >
              <Background gap={26} size={1.6} color="var(--map-dot)" />
              <Controls showInteractive={false} position="top-left" />
              <MiniMap
                pannable
                zoomable
                position="top-right"
                ariaLabel="Mini-carte"
                nodeColor="var(--idle)"
                maskColor="var(--map-mask)"
                nodeBorderRadius={20}
              />
            </ReactFlow>
          </MapContext.Provider>
          {canEdit && (
            <button type="button" className="map-tool" onClick={layoutAll}>
              <LayoutGrid size={17} aria-hidden /> Auto-disposition
            </button>
          )}
          {topology.switches.length === 0 && !draft && (
            <div className="map-empty">
              <DeviceIcon kind="switch" size={120} />
              <b>La carte est vide.</b>
              <span>
                {canEdit
                  ? 'Glissez un switch ici pour commencer votre réseau.'
                  : 'Aucun équipement pour le moment.'}
              </span>
            </div>
          )}
          {cabling && (
            <p className="map-hint" role="status">
              <Cable size={16} aria-hidden />{' '}
              {cableFrom
                ? `${nameOf(cableFrom)} choisi : cliquez sur l’équipement à relier.`
                : 'Cliquez sur le premier équipement à relier.'}
              <button
                type="button"
                onClick={() => {
                  setCabling(false);
                  setCableFrom(null);
                }}
              >
                Annuler
              </button>
            </p>
          )}
        </div>
        {canEdit && (
          <div className="palette" role="toolbar" aria-label="Équipements à ajouter">
            {PALETTE.map((item) => (
              <button
                type="button"
                key={item.kind}
                draggable
                className="palette-item"
                title="Glissez sur la carte, ou cliquez"
                onClick={() => placeAtCenter(item.kind)}
                onDragStart={(event) => {
                  event.dataTransfer.setData(DND, item.kind);
                  event.dataTransfer.effectAllowed = 'copy';
                  const icon = event.currentTarget.querySelector('svg');
                  if (icon) event.dataTransfer.setDragImage(icon, 32, 32);
                }}
              >
                <DeviceIcon kind={item.kind} size={64} />
                <span>
                  <b>{item.label}</b>
                  <small>{item.hint}</small>
                </span>
              </button>
            ))}
            <span className="palette-divider" />
            <button
              type="button"
              className={`palette-item ${cabling ? 'is-active' : ''}`}
              aria-pressed={cabling}
              title="Reliez deux équipements en deux clics"
              onClick={() => {
                setDraft(null);
                setCableFrom(null);
                setCabling(!cabling);
              }}
            >
              <DeviceIcon kind="cable" size={64} />
              <span>
                <b>Câble</b>
                <small>Relier deux éléments</small>
              </span>
            </button>
          </div>
        )}
      </div>
      <aside className="inspector" aria-label="Configuration">
        {task && (
          <p
            className={`task task-${task.kind}`}
            role={task.kind === 'erreur' ? 'alert' : 'status'}
          >
            {task.kind === 'cours' && <i className="task-spinner" />}
            <span>{task.text}</span>
            {task.kind !== 'cours' && (
              <button type="button" aria-label="Masquer le message" onClick={() => setTask(null)}>
                <X size={16} aria-hidden />
              </button>
            )}
          </p>
        )}
        {draft ? (
          <DraftPanel
            key={`${draft.kind}-${draft.position.x}-${draft.position.y}`}
            draft={draft}
            switches={topology.switches}
            busy={busy}
            onChange={setDraft}
            onCreate={(item) => void create(item)}
            onCancel={() => setDraft(null)}
          />
        ) : sw ? (
          <SwitchPanel
            sw={sw}
            topology={topology}
            canEdit={canEdit}
            busy={busy}
            onLink={(id) => connect(sw.id, id)}
            onUnlink={unlink}
            onSelect={(id) => setSelected({ type: 'machine', id })}
            onRemove={() =>
              remove(
                sw.nom,
                `/topology/switches/${sw.id}`,
                `Supprimer le switch ${sw.nom} ? Il doit être vide : ni machine, ni câble, ni règle.`,
              )
            }
          />
        ) : machine ? (
          <MachinePanel
            key={`${machine.id}-${machine.vcpu}-${machine.memoire_mo}-${machine.disque_go}`}
            machine={machine}
            switches={topology.switches}
            canEdit={canEdit}
            busy={busy}
            onAttach={(id) => attach(machine, id)}
            onConsole={() => setConsoleFor({ id: machine.id, nom: machine.nom })}
            onPower={(on) =>
              void run(
                [
                  {
                    text: `${on ? 'Démarrage' : 'Arrêt'} de ${machine.nom}…`,
                    call: () =>
                      send('POST', `/topology/machines/${machine.id}/${on ? 'start' : 'stop'}`, {}),
                  },
                ],
                `${machine.nom} est ${on ? 'démarrée' : 'arrêtée'}.`,
              )
            }
            onResize={(values) =>
              void run(
                [
                  {
                    text: `Modification de ${machine.nom}…`,
                    call: () => send('PATCH', `/topology/machines/${machine.id}`, values),
                  },
                ],
                `Les ressources de ${machine.nom} sont à jour.`,
              )
            }
            onRemove={() =>
              remove(
                machine.nom,
                `/topology/machines/${machine.id}`,
                `Supprimer la machine ${machine.nom} et son disque ?`,
              )
            }
          />
        ) : link ? (
          <>
            <header className="inspector-head">
              <DeviceIcon kind="cable" size={76} />
              <div>
                <h2>Câble</h2>
                <Status etat={link.etat} />
              </div>
            </header>
            <dl className="facts">
              <div>
                <dt>Entre</dt>
                <dd>
                  {nameOf(link.a_id ?? '')} ↔ {nameOf(link.b_id ?? '')}
                </dd>
              </div>
              <div>
                <dt>Débit mesuré</dt>
                <dd>
                  {link.debit_mbps == null
                    ? 'Pas encore mesuré'
                    : `${link.debit_mbps.toLocaleString('fr-FR')} Mbit/s`}
                </dd>
              </div>
            </dl>
            {canEdit && (
              <button
                type="button"
                className="danger-button"
                disabled={busy}
                onClick={() => unlink(link.id, nameOf(link.a_id ?? ''), nameOf(link.b_id ?? ''))}
              >
                <Unplug size={16} aria-hidden /> Débrancher
              </button>
            )}
          </>
        ) : (
          <>
            <h2>{canEdit ? 'Construire le réseau' : 'Votre réseau'}</h2>
            {canEdit ? (
              <ol className="guide">
                <li>
                  <b>Glissez un équipement</b> du bas de la carte vers l’endroit voulu.
                </li>
                <li>
                  <b>Choisissez ses réglages</b> ici, puis ajoutez-le au réseau.
                </li>
                <li>
                  <b>Prenez l’outil Câble</b> et cliquez sur les deux éléments à relier. Vous pouvez
                  aussi tirer la prise jaune d’un équipement.
                </li>
              </ol>
            ) : (
              <p>Cliquez sur un équipement ou un câble pour voir ses détails.</p>
            )}
            <dl className="facts">
              <div>
                <dt>Switchs</dt>
                <dd>{topology.switches.length}</dd>
              </div>
              <div>
                <dt>Machines démarrées</dt>
                <dd>
                  {
                    topology.machines.filter(
                      (m) => m.etat === 'demarree' && m.statut_sync !== 'ecart',
                    ).length
                  }{' '}
                  / {topology.machines.length}
                </dd>
              </div>
              <div>
                <dt>Câbles entre switchs</dt>
                <dd>{topology.liens.length}</dd>
              </div>
            </dl>
            <ul className="legend">
              <li>
                <i className="led led-on" /> En service
              </li>
              <li>
                <i className="led led-off" /> Arrêté
              </li>
              <li>
                <i className="led led-error" /> En panne
              </li>
              <li>
                <span className="device-drift">Écart</span> À corriger
              </li>
            </ul>
          </>
        )}
      </aside>
      {consoleFor && (
        <MachineConsole
          machineId={consoleFor.id}
          name={consoleFor.nom}
          onClose={() => setConsoleFor(null)}
        />
      )}
    </div>
  );
}

function Status({ etat }: { etat: string }): React.JSX.Element {
  return (
    <span className="device-status">
      <i className={`led led-${ledOf(etat)}`} />
      {stateLabel[etat] ?? etat}
    </span>
  );
}
type Resources = { vcpu: number; memoire_mo: number; disque_go: number };
function ResourceFields({
  value,
  disabled,
  onChange,
}: {
  value: Resources;
  disabled?: boolean;
  onChange: (value: Resources) => void;
}): React.JSX.Element {
  return (
    <div className="resource-fields">
      <label>
        Processeurs
        <select
          value={value.vcpu}
          disabled={disabled}
          onChange={(event) => onChange({ ...value, vcpu: Number(event.target.value) })}
        >
          {[...new Set([1, 2, 4, 6, 8, value.vcpu])]
            .sort((a, b) => a - b)
            .map((n) => (
              <option key={n} value={n}>
                {n} vCPU
              </option>
            ))}
        </select>
      </label>
      <label>
        Mémoire
        <select
          value={value.memoire_mo}
          disabled={disabled}
          onChange={(event) => onChange({ ...value, memoire_mo: Number(event.target.value) })}
        >
          {[...new Set([512, 1024, 2048, 4096, 8192, value.memoire_mo])]
            .sort((a, b) => a - b)
            .map((n) => (
              <option key={n} value={n}>
                {memoryLabel(n)}
              </option>
            ))}
        </select>
      </label>
      <label>
        Disque (Go)
        <input
          type="number"
          min={1}
          max={100}
          required
          value={value.disque_go}
          disabled={disabled}
          onChange={(event) => onChange({ ...value, disque_go: Number(event.target.value) })}
        />
      </label>
    </div>
  );
}
function DraftPanel({
  draft,
  switches,
  busy,
  onChange,
  onCreate,
  onCancel,
}: {
  draft: Draft;
  switches: Switch[];
  busy: boolean;
  onChange: (draft: Draft) => void;
  onCreate: (draft: Draft) => void;
  onCancel: () => void;
}): React.JSX.Element {
  const isSwitch = draft.kind === 'switch';
  const title = isSwitch ? 'Nouveau switch' : `Nouvelle machine`;
  return (
    <form
      className="inspector-form"
      onSubmit={(event) => {
        event.preventDefault();
        onCreate(draft);
      }}
    >
      <header className="inspector-head">
        <DeviceIcon kind={draft.kind} size={76} />
        <div>
          <h2>{title}</h2>
          <span className="device-status">
            {isSwitch
              ? 'Switch OpenFlow 1.3'
              : `${MODELS[draft.kind as MachineModel].label} · Debian 12`}
          </span>
        </div>
      </header>
      <label>
        Nom
        <input
          autoFocus
          onFocus={(event) => event.target.select()}
          value={draft.nom}
          onChange={(event) => onChange({ ...draft, nom: event.target.value })}
          pattern={isSwitch ? '[a-z][a-z0-9_\\-]{1,14}' : '[a-z][a-z0-9_\\-]{1,30}'}
          title="Minuscules, chiffres, - et _ ; commence par une lettre."
          required
        />
      </label>
      {!isSwitch && (
        <>
          <label>
            Branchée sur
            <select
              value={draft.switch_id}
              onChange={(event) => onChange({ ...draft, switch_id: event.target.value })}
            >
              {switches.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.nom}
                </option>
              ))}
            </select>
          </label>
          <ResourceFields value={draft} onChange={(value) => onChange({ ...draft, ...value })} />
        </>
      )}
      <div className="inspector-actions">
        <button className="primary-button" disabled={busy}>
          Ajouter au réseau
        </button>
        <button type="button" className="secondary-button" onClick={onCancel}>
          Annuler
        </button>
      </div>
    </form>
  );
}
function SwitchPanel({
  sw,
  topology,
  canEdit,
  busy,
  onLink,
  onUnlink,
  onSelect,
  onRemove,
}: {
  sw: Switch;
  topology: EditorTopology;
  canEdit: boolean;
  busy: boolean;
  onLink: (id: string) => void;
  onUnlink: (id: string, a: string, b: string) => void;
  onSelect: (id: string) => void;
  onRemove: () => void;
}): React.JSX.Element {
  const machines = topology.machines.filter((m) => m.switch_id === sw.id);
  const links = topology.liens
    .filter((l) => l.a_id === sw.id || l.b_id === sw.id)
    .map((l) => ({
      ...l,
      other: topology.switches.find((s) => s.id === (l.a_id === sw.id ? l.b_id : l.a_id)),
    }));
  const candidates = [
    ...topology.switches.filter((s) => s.id !== sw.id && !links.some((l) => l.other?.id === s.id)),
    ...topology.machines.filter((m) => m.switch_id !== sw.id),
  ];
  return (
    <>
      <header className="inspector-head">
        <DeviceIcon kind="switch" state={ledOf(sw.etat, sw.statut_sync)} size={76} />
        <div>
          <h2>{sw.nom}</h2>
          <Status etat={sw.etat} />
        </div>
      </header>
      {syncLabel(sw.statut_sync) && <p className="notice">{syncLabel(sw.statut_sync)}</p>}
      <dl className="facts">
        <div>
          <dt>Règles actives</dt>
          <dd>{sw.nombre_regles ?? 0}</dd>
        </div>
        <div>
          <dt>Identifiant</dt>
          <dd className="mono">{sw.dpid}</dd>
        </div>
      </dl>
      <h3>Relié à</h3>
      {links.length + machines.length === 0 && <p className="muted">Rien pour le moment.</p>}
      <ul className="relations">
        {links.map((l) => (
          <li key={l.id}>
            <DeviceIcon kind="switch" state={ledOf(l.etat)} size={34} />
            <b>{l.other?.nom ?? '—'}</b>
            {canEdit && (
              <button
                type="button"
                disabled={busy}
                aria-label={`Débrancher ${l.other?.nom ?? ''}`}
                title="Débrancher"
                onClick={() => onUnlink(l.id, sw.nom, l.other?.nom ?? '')}
              >
                <Unplug size={16} aria-hidden />
              </button>
            )}
          </li>
        ))}
        {machines.map((m) => (
          <li key={m.id}>
            <DeviceIcon
              kind={machineModel(m.vcpu, m.memoire_mo)}
              state={ledOf(m.etat, m.statut_sync)}
              size={34}
            />
            <button type="button" className="relation-name" onClick={() => onSelect(m.id)}>
              {m.nom}
            </button>
            <small>{m.ip}</small>
          </li>
        ))}
      </ul>
      {canEdit && candidates.length > 0 && (
        <label>
          Relier à
          <select
            value=""
            disabled={busy}
            onChange={(event) => {
              if (event.target.value) onLink(event.target.value);
            }}
          >
            <option value="">Choisir un équipement…</option>
            {candidates.map((item) => (
              <option key={item.id} value={item.id}>
                {item.nom}
              </option>
            ))}
          </select>
        </label>
      )}
      {canEdit && (
        <button type="button" className="danger-button" disabled={busy} onClick={onRemove}>
          <Trash2 size={16} aria-hidden /> Supprimer le switch
        </button>
      )}
    </>
  );
}
function MachinePanel({
  machine,
  switches,
  canEdit,
  busy,
  onAttach,
  onConsole,
  onPower,
  onResize,
  onRemove,
}: {
  machine: Machine;
  switches: Switch[];
  canEdit: boolean;
  busy: boolean;
  onAttach: (id: string) => void;
  onConsole: () => void;
  onPower: (on: boolean) => void;
  onResize: (value: Resources) => void;
  onRemove: () => void;
}): React.JSX.Element {
  const initial = {
    vcpu: machine.vcpu ?? 2,
    memoire_mo: machine.memoire_mo ?? 2048,
    disque_go: machine.disque_go ?? 20,
  };
  const [resources, setResources] = useState<Resources>(initial);
  const running = machine.etat === 'demarree';
  const changed = (Object.keys(initial) as Array<keyof Resources>).some(
    (key) => initial[key] !== resources[key],
  );
  return (
    <>
      <header className="inspector-head">
        <DeviceIcon
          kind={machineModel(machine.vcpu, machine.memoire_mo)}
          state={ledOf(machine.etat, machine.statut_sync)}
          size={76}
        />
        <div>
          <h2>{machine.nom}</h2>
          <Status etat={machine.etat} />
        </div>
      </header>
      {syncLabel(machine.statut_sync) && <p className="notice">{syncLabel(machine.statut_sync)}</p>}
      {canEdit && (
        <div className="inspector-actions">
          {running ? (
            <>
              <button
                type="button"
                className="secondary-button"
                disabled={busy}
                onClick={() => onPower(false)}
              >
                <Square size={15} aria-hidden /> Arrêter
              </button>
              <button type="button" className="secondary-button" onClick={onConsole}>
                <SquareTerminal size={16} aria-hidden /> Console
              </button>
            </>
          ) : (
            <button
              type="button"
              className="primary-button"
              disabled={busy}
              onClick={() => onPower(true)}
            >
              <Play size={15} aria-hidden /> Démarrer
            </button>
          )}
        </div>
      )}
      <dl className="facts">
        <div>
          <dt>Adresse IP</dt>
          <dd className="mono">{machine.ip ?? '—'}</dd>
        </div>
        <div>
          <dt>Adresse MAC</dt>
          <dd className="mono">{machine.mac ?? '—'}</dd>
        </div>
      </dl>
      <label>
        Branchée sur
        <select
          value={machine.switch_id ?? ''}
          disabled={!canEdit || busy}
          onChange={(event) => onAttach(event.target.value)}
        >
          {!machine.switch_id && <option value="">Aucun switch</option>}
          {switches.map((item) => (
            <option key={item.id} value={item.id}>
              {item.nom}
            </option>
          ))}
        </select>
      </label>
      <form
        className="inspector-form"
        onSubmit={(event) => {
          event.preventDefault();
          onResize(resources);
        }}
      >
        <ResourceFields
          value={resources}
          disabled={!canEdit || running || busy}
          onChange={setResources}
        />
        {canEdit && running && (
          <p className="muted">Arrêtez la machine pour modifier ses ressources.</p>
        )}
        {changed && (
          <button className="primary-button" disabled={busy}>
            Enregistrer
          </button>
        )}
      </form>
      {canEdit && (
        <button type="button" className="danger-button" disabled={busy} onClick={onRemove}>
          <Trash2 size={16} aria-hidden /> Supprimer la machine
        </button>
      )}
    </>
  );
}
export function TopologyEditor(props: {
  topology: EditorTopology;
  role: Role;
  onChanged: () => void;
}): React.JSX.Element {
  return (
    <ReactFlowProvider>
      <Editor {...props} />
    </ReactFlowProvider>
  );
}
