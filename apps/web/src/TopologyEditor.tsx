import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Background, Controls, Handle, MarkerType, MiniMap, Position, ReactFlow, ReactFlowProvider, useEdgesState, useNodesState, useNodesInitialized, useReactFlow, type Connection, type Edge, type Node, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './topology.css';
import { send } from './http';
import { MachineConsole } from './MachineConsole';
import { autoLayout, decideConnection, edgeColor, toFlow, type FlowNode, type TopoInput } from './topology-layout';

type Role = 'observateur' | 'operateur' | 'administrateur';
export type EditorTopology = TopoInput & { hotes: Array<{ id: string; nom: string }>; machines: Array<TopoInput['machines'][number] & { vcpu?: number; memoire_mo?: number }> };
type NodeData = FlowNode['data'] & Record<string, unknown>;
const stateLabel: Record<string, string> = { actif: 'Actif', deconnecte: 'Déconnecté', en_panne: 'En panne', demarree: 'Démarrée', arretee: 'Arrêtée', creee: 'Créée', erreur: 'Erreur' };
const syncLabel = (sync?: string): string => sync === 'ecart' ? 'Écart avec le réel' : sync === 'erreur' ? 'Erreur de synchronisation' : sync === 'a_appliquer' ? 'À appliquer' : '';

function SwitchNode({ data, selected }: NodeProps<Node<NodeData>>): React.JSX.Element {
  return <div className={`flow-node flow-switch state-${data.etat} ${selected ? 'is-selected' : ''}`} role="group" aria-label={`Switch ${data.nom}, ${stateLabel[data.etat] ?? data.etat}`}>
    <Handle type="source" position={Position.Right} id="r" /><Handle type="target" position={Position.Left} id="l" /><Handle type="source" position={Position.Bottom} id="b" />
    <span className="flow-icon" aria-hidden="true">⌘</span><span><b>{data.nom}</b><small>{stateLabel[data.etat] ?? data.etat}</small></span>
    {data.sync === 'ecart' && <span className="flow-badge" title="Écart de synchronisation">≠</span>}
  </div>;
}
function MachineNode({ data, selected }: NodeProps<Node<NodeData>>): React.JSX.Element {
  return <div className={`flow-node flow-machine state-${data.etat} ${selected ? 'is-selected' : ''}`} role="group" aria-label={`Machine ${data.nom}, ${stateLabel[data.etat] ?? data.etat}`}>
    <Handle type="target" position={Position.Top} id="t" /><Handle type="source" position={Position.Bottom} id="b" />
    <span className="flow-icon" aria-hidden="true">▤</span><span><b>{data.nom}</b><small>{data.ip ?? '—'} · {stateLabel[data.etat] ?? data.etat}</small></span>
    {data.sync === 'ecart' && <span className="flow-badge" title="Écart de synchronisation">≠</span>}
  </div>;
}
const nodeTypes = { switch: SwitchNode, machine: MachineNode };

function Editor({ topology, role, onChanged }: { topology: EditorTopology; role: Role; onChanged: () => void }): React.JSX.Element {
  const canEdit = role !== 'observateur';
  const flow = useMemo(() => toFlow(topology), [topology]);
  const toEdges = useCallback((edges: typeof flow.edges): Edge[] => edges.map((e) => ({
    id: e.id, source: e.source, target: e.target, animated: false, type: 'smoothstep', selectable: e.kind === 'lien',
    style: { stroke: edgeColor(e.etat, e.sync), strokeWidth: e.kind === 'lien' ? 3 : 2, ...(e.sync === 'ecart' ? { strokeDasharray: '6 4' } : {}) },
    markerEnd: { type: MarkerType.ArrowClosed, color: edgeColor(e.etat, e.sync) },
    ...(e.kind === 'lien' ? { label: stateLabel[e.etat] ?? e.etat } : {}),
  })), []);
  const [nodes, setNodes, onNodesChange] = useNodesState<Node<NodeData>>(flow.nodes as Array<Node<NodeData>>);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(toEdges(flow.edges));
  const [selected, setSelected] = useState<{ type: 'switch' | 'machine' | 'lien'; id: string } | null>(null);
  const [message, setMessage] = useState<{ kind: 'info' | 'erreur'; text: string } | null>(null);
  const [newSwitch, setNewSwitch] = useState(''); const [consoleFor, setConsoleFor] = useState<{ id: string; nom: string } | null>(null);
  const dragging = useRef(false);
  const reactFlow = useReactFlow();
  // Recadre la carte quand des éléments apparaissent ou disparaissent (sans toucher au zoom pendant un simple déplacement).
  const measured = useNodesInitialized();
  useEffect(() => { if (!measured) return; const timer = setTimeout(() => { void reactFlow.fitView({ padding: 0.15, duration: 200 }); }, 80); return () => clearTimeout(timer); }, [measured, nodes.length, reactFlow]);

  // Resynchronise la carte avec l'état serveur : les nœuds existants gardent leur position (et leurs dimensions mesurées),
  // seuls leurs libellés changent ; les nouveaux nœuds reçoivent la position enregistrée ou calculée.
  useEffect(() => {
    if (dragging.current) return;
    setNodes((current) => {
      const previous = new Map(current.map((node) => [node.id, node]));
      const next = (flow.nodes as Array<Node<NodeData>>).map((node) => {
        const existing = previous.get(node.id);
        if (!existing) return node;
        const same = existing.data.etat === node.data.etat && existing.data.nom === node.data.nom && existing.data.sync === node.data.sync && existing.data.ip === node.data.ip;
        return same ? existing : { ...existing, data: node.data };
      });
      const unchanged = next.length === current.length && next.every((node, index) => node === current[index]);
      return unchanged ? current : next;
    });
    setEdges(toEdges(flow.edges));
  }, [flow, setNodes, setEdges, toEdges]);

  const say = (kind: 'info' | 'erreur', text: string): void => setMessage({ kind, text });
  const run = async (label: string, task: () => Promise<unknown>): Promise<void> => {
    try { await task(); say('info', `${label} : opération envoyée. Son avancement est visible dans « Opérations ».`); setTimeout(onChanged, 1200); }
    catch (error) { say('erreur', error instanceof Error ? error.message : 'La requête a échoué.'); }
  };
  const savePositions = (items: Array<{ id: string; type: 'switch' | 'machine'; x: number; y: number }>): void => {
    if (!canEdit || !items.length) return;
    void send('PUT', '/topology/positions', { items }).catch((error: unknown) => say('erreur', error instanceof Error ? error.message : 'Positions non enregistrées.'));
  };
  const onConnect = (connection: Connection): void => {
    if (!canEdit || !connection.source || !connection.target) return;
    const decision = decideConnection(nodes, connection.source, connection.target);
    if (decision.action === 'refus') return say('erreur', decision.message);
    if (decision.action === 'lien') void run('Création du lien', () => send('POST', '/topology/links', { a_id: decision.a, b_id: decision.b }));
    else void run('Rattachement', () => send('POST', `/topology/machines/${decision.machine}/attach`, { switch_id: decision.switchId }));
  };
  const layoutAll = (): void => {
    const layout = autoLayout(topology);
    setNodes((current) => current.map((node) => ({ ...node, position: layout.get(node.id) ?? node.position })));
    savePositions([...layout].map(([id, p]) => ({ id, type: topology.switches.some((s) => s.id === id) ? 'switch' as const : 'machine' as const, x: p.x, y: p.y })));
    say('info', 'Disposition automatique appliquée et enregistrée.');
    setTimeout(() => { void reactFlow.fitView({ padding: 0.15, duration: 200 }); }, 80);
  };
  const machine = selected?.type === 'machine' ? topology.machines.find((m) => m.id === selected.id) : undefined;
  const sw = selected?.type === 'switch' ? topology.switches.find((s) => s.id === selected.id) : undefined;
  const hostId = topology.hotes[0]?.id ?? '';

  return <div className="topology-editor">
    <div className="editor-toolbar" role="toolbar" aria-label="Outils de la carte">
      {canEdit && <form onSubmit={(event) => { event.preventDefault(); const nom = newSwitch.trim(); if (!nom) return; void run(`Création du switch ${nom}`, () => send('POST', '/topology/switches', { hote_id: hostId, nom })); setNewSwitch(''); }}>
        <label>Nouveau switch<input value={newSwitch} onChange={(event) => setNewSwitch(event.target.value)} placeholder="ex. s4" maxLength={15} /></label>
        <button className="primary-button" type="submit">Ajouter</button>
      </form>}
      <button type="button" onClick={layoutAll} disabled={!canEdit}>Auto-disposition</button>
      <span className="editor-hint">{canEdit ? 'Glissez d’un nœud à un autre pour câbler : switch ↔ switch crée un lien, machine ↔ switch rattache la machine (arrêtée).' : 'Lecture seule.'}</span>
    </div>
    <div className="editor-body">
      <div className="editor-canvas" aria-label="Carte du réseau">
        <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={onConnect}
          nodesDraggable={canEdit} nodesConnectable={canEdit} elementsSelectable fitView minZoom={0.3} maxZoom={1.8} deleteKeyCode={null}
          onNodeDragStart={() => { dragging.current = true; }}
          onNodeDragStop={(_event, node) => { dragging.current = false; savePositions([{ id: node.id, type: node.type === 'switch' ? 'switch' : 'machine', x: node.position.x, y: node.position.y }]); }}
          onNodeClick={(_event, node) => setSelected({ type: node.type === 'switch' ? 'switch' : 'machine', id: node.id })}
          onEdgeClick={(_event, edge) => setSelected(edge.id.startsWith('lien:') ? { type: 'lien', id: edge.id.slice(5) } : null)}
          onPaneClick={() => setSelected(null)}>
          <Background gap={20} /><Controls showInteractive={false} /><MiniMap pannable zoomable nodeStrokeWidth={2} ariaLabel="Mini-carte" />
        </ReactFlow>
        {topology.switches.length === 0 && <div className="editor-empty">Aucun switch : ajoutez-en un pour commencer.</div>}
      </div>
      <aside className="editor-side" aria-live="polite">
        <h3>Détails</h3>
        {!selected && <p className="muted">Sélectionnez un switch, une machine ou un lien.</p>}
        {sw && <><p><b>{sw.nom}</b> · {stateLabel[sw.etat] ?? sw.etat}</p><p className="muted mono">DPID {sw.dpid}</p>{syncLabel(sw.statut_sync) && <p className="warn">{syncLabel(sw.statut_sync)}</p>}
          {canEdit && <button className="danger-button" onClick={() => { if (window.confirm(`Supprimer le switch ${sw.nom} ? Il doit être vide (sans machine, lien ni règle).`)) void run(`Suppression de ${sw.nom}`, () => send('DELETE', `/topology/switches/${sw.id}`)); }}>Supprimer le switch</button>}</>}
        {machine && <><p><b>{machine.nom}</b> · {stateLabel[machine.etat] ?? machine.etat}</p><p className="muted mono">{machine.ip}</p>{syncLabel(machine.statut_sync) && <p className="warn">{syncLabel(machine.statut_sync)}</p>}
          <div className="side-actions">
            {canEdit && machine.etat !== 'demarree' && <button onClick={() => void run(`Démarrage de ${machine.nom}`, () => send('POST', `/topology/machines/${machine.id}/start`, {}))}>Démarrer</button>}
            {canEdit && machine.etat === 'demarree' && <button onClick={() => void run(`Arrêt de ${machine.nom}`, () => send('POST', `/topology/machines/${machine.id}/stop`, {}))}>Arrêter</button>}
            {canEdit && machine.etat === 'demarree' && <button onClick={() => setConsoleFor({ id: machine.id, nom: machine.nom })}>Console</button>}
            {canEdit && <button className="danger-button" onClick={() => { if (window.confirm(`Supprimer la machine ${machine.nom} ?`)) void run(`Suppression de ${machine.nom}`, () => send('DELETE', `/topology/machines/${machine.id}`)); }}>Supprimer</button>}
          </div></>}
        {selected?.type === 'lien' && <><p><b>Lien entre switchs</b></p>{canEdit && <button className="danger-button" onClick={() => { if (window.confirm('Supprimer ce lien ?')) void run('Suppression du lien', () => send('DELETE', `/topology/links/${selected.id}`)); }}>Supprimer le lien</button>}</>}
        {message && <p role={message.kind === 'erreur' ? 'alert' : 'status'} className={message.kind === 'erreur' ? 'error' : 'info'}>{message.text}</p>}
        <div className="canvas-legend"><span><i className="status-dot" /> Actif</span><span><i className="legend-line" /> Lien</span><span><i className="legend-hatched" /> Écart</span></div>
      </aside>
    </div>
    {consoleFor && <MachineConsole machineId={consoleFor.id} name={consoleFor.nom} onClose={() => setConsoleFor(null)} />}
  </div>;
}
export function TopologyEditor(props: { topology: EditorTopology; role: Role; onChanged: () => void }): React.JSX.Element {
  return <ReactFlowProvider><Editor {...props} /></ReactFlowProvider>;
}
