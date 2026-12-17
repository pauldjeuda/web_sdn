import { useEffect, useState } from 'react';

type User = { id: string; nom: string; email: string; role: 'observateur' | 'operateur' | 'administrateur'; doit_changer_mot_de_passe: boolean };
type Topology = { hotes: Array<{ id: string; nom: string; etat: string }>; switches: Array<{ id: string; nom: string; dpid: string; etat: string; nombre_regles: number }>; machines: Array<{ id: string; nom: string; switch_id?: string; ip: string; mac: string; etat: string }>; liens: Array<{ id: string; src?: { dpid: string }; dst?: { dpid: string }; etat: string; debit_mbps: number }> };
type Summary = { machines_actives: number; switches_connectes: number; regles_actives: number; alertes_ouvertes: number; operations_en_cours: number; debit_total_bps: number; tendances?: { machines: number; debit: number } };
type MetricSample = Pick<Summary, 'machines_actives'|'switches_connectes'|'regles_actives'|'debit_total_bps'> & { collected_at: string };
type Alert = { id: string; code: string; gravite: 'avertissement' | 'critique'; cible_id: string; message: string; ouverte_le: string };
type ReconciliationReport = { id: string; host_id: string; debut: string; fin: string; total: number; ecarts: Array<{ type: 'switch'|'machine'|'link'|'flow'; kind: 'MANQUANT'|'DIVERGENT'|'SUPPLEMENTAIRE'|'NON_GERE'; id: string; details: string; corrigeable: boolean }> };
type Operation = { id: string; type: string; cible_type: string; cible_id: string; statut: string; cree_le: string; annulee_par_id: string | null; erreur?: { detail?: string } | string | null; parametres?: Record<string, unknown> };
type MachineInput = { hote_id: string; switch_id: string; nom: string; vcpu: number; memoire_mo: number; disque_go: number; image: string };
type Page = 'dashboard' | 'topology' | 'machines' | 'flows' | 'policies' | 'operations' | 'monitoring' | 'users' | 'audit' | 'profile';
const navigation: Array<{ page: Page; label: string; icon: string; roles?: User['role'][] }> = [
  { page: 'dashboard', label: 'Vue d’ensemble', icon: '◫' }, { page: 'topology', label: 'Topologie', icon: '⌘' },
  { page: 'machines', label: 'Machines', icon: '▤' }, { page: 'flows', label: 'Règles de flux', icon: '⇄' },
  { page: 'policies', label: 'Modèles', icon: '◈' }, { page: 'operations', label: 'Opérations', icon: '◷', roles: ['operateur', 'administrateur'] },
  { page: 'monitoring', label: 'Supervision', icon: '⌁' }, { page: 'users', label: 'Utilisateurs', icon: '♙', roles: ['administrateur'] },
  { page: 'audit', label: 'Journal d’audit', icon: '≋', roles: ['administrateur'] },
];
const fallbackTopology: Topology = {
  hotes: [{ id: 'host-1', nom: 'hote-sim-01', etat: 'en_ligne' }],
  switches: [{ id: 'sw-1', nom: 's1', dpid: '0000000000000001', etat: 'actif', nombre_regles: 4 }, { id: 'sw-2', nom: 's2', dpid: '0000000000000002', etat: 'actif', nombre_regles: 3 }, { id: 'sw-3', nom: 's3', dpid: '0000000000000003', etat: 'actif', nombre_regles: 2 }],
  machines: Array.from({ length: 6 }, (_, i) => ({ id: `vm${i + 1}`, nom: `vm${i + 1}`, switch_id: `sw-${Math.ceil((i + 1) / 2)}`, ip: `10.10.0.${i + 11}`, mac: `02:00:00:00:10:${(i + 1).toString(16).padStart(2, '0')}`, etat: 'demarree' })),
  liens: [{ id: 'l1', etat: 'actif', debit_mbps: 14.2 }, { id: 'l2', etat: 'actif', debit_mbps: 8.4 }],
};

async function csrf(): Promise<string> {
  const result = await fetch('/api/v1/auth/csrf', { credentials: 'include' }).then((r) => r.json()) as { csrfToken: string };
  return result.csrfToken;
}
async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/v1${path}`, { credentials: 'include', ...init, headers: { 'content-type': 'application/json', ...(init?.method && init.method !== 'GET' ? { 'Idempotency-Key': crypto.randomUUID() } : {}), ...init?.headers } });
  if (!response.ok) { const failure = await response.json().catch(() => ({})) as { detail?: string; code?: string }; throw new Error(failure.detail ?? failure.code ?? (response.status === 401 ? 'SESSION_REQUIRED' : `HTTP_${response.status}`)); }
  return await response.json() as T;
}
async function mutate<T>(path: string, body: unknown): Promise<T> {
  const token = await csrf();
  return api<T>(path, { method: 'POST', headers: { 'x-csrf-token': token, 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify(body) });
}
function App(): React.JSX.Element {
  const [user, setUser] = useState<User | null>(null);
  const [page, setPage] = useState<Page>('dashboard');
  const [theme, setTheme] = useState(() => localStorage.getItem('sdn-theme') ?? 'light');
  const [topology, setTopology] = useState<Topology>(fallbackTopology);
  const [summary, setSummary] = useState<Summary>({ machines_actives: 6, switches_connectes: 3, regles_actives: 9, alertes_ouvertes: 0, operations_en_cours: 0, debit_total_bps: 2_400_000, tendances: { machines: 1.2, debit: 4.8 } });
  const [operations, setOperations] = useState<Operation[]>([]);
  const [metricsHistory, setMetricsHistory] = useState<MetricSample[]>([]);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [reconciliation, setReconciliation] = useState<ReconciliationReport | null>(null);
  const [realtime, setRealtime] = useState(false);
  const [showCommand, setShowCommand] = useState(false);
  const [loading, setLoading] = useState(true);
  useEffect(() => { document.documentElement.dataset.theme = theme; localStorage.setItem('sdn-theme', theme); }, [theme]);
  useEffect(() => {
    void api<{ user: User }>('/auth/me').then((result) => setUser(result.user)).catch(() => setUser(null)).finally(() => setLoading(false));
  }, []);
  useEffect(() => {
    if (!user) return;
    const refresh = (): void => {
      void api<Topology>('/topology').then(setTopology).catch(() => undefined);
      void api<Summary>('/metrics/summary').then(setSummary).catch(() => undefined);
      if (user.role !== 'observateur') void api<{ items: Operation[] }>('/operations').then((result) => setOperations(result.items)).catch(() => undefined);
    };
    refresh();
    const interval = window.setInterval(refresh, 2000);
    return () => window.clearInterval(interval);
  }, [user]);
  useEffect(() => {
    if (!user) return;
    const refresh = (): void => {
      void api<{ items: MetricSample[] }>('/metrics/history?minutes=60').then((result) => setMetricsHistory(result.items)).catch(() => undefined);
      void api<{ items: Alert[] }>('/alerts').then((result) => setAlerts(result.items)).catch(() => undefined);
      void api<{ rapport: ReconciliationReport | null }>('/reconciliation').then((result) => setReconciliation(result.rapport)).catch(() => undefined);
    };
    refresh();
    const interval = window.setInterval(refresh, 15_000);
    return () => window.clearInterval(interval);
  }, [user]);
  useEffect(() => { setSummary((current) => ({ ...current, alertes_ouvertes: alerts.length })); }, [alerts]);
  useEffect(() => {
    if (!user) return;
    let stopped = false;
    let socket: WebSocket | undefined;
    let retryTimer = 0;
    let retryDelay = 1000;
    const connect = (): void => {
      if (stopped) return;
      const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      socket = new WebSocket(`${protocol}//${location.host}/ws`);
      socket.onopen = () => { retryDelay = 1000; setRealtime(true); };
      socket.onmessage = (message) => {
        try {
          const event = JSON.parse(String(message.data)) as { event?: string; data?: Record<string, unknown> };
          if (event.event === 'metrics.updated' && event.data) {
            const sample = event.data as unknown as MetricSample;
            setSummary((current) => ({ ...current, machines_actives: sample.machines_actives, switches_connectes: sample.switches_connectes, regles_actives: sample.regles_actives, debit_total_bps: sample.debit_total_bps }));
            setMetricsHistory((current) => [...current.filter((item) => item.collected_at !== sample.collected_at), sample].slice(-240));
          } else if (event.event === 'alert.raised' && event.data) {
            const alert = event.data as unknown as Alert;
            setAlerts((current) => current.some((item) => item.id === alert.id) ? current : [...current, alert]);
          } else if (event.event === 'alert.cleared' && event.data) {
            const resolvedId = String(event.data.id ?? '');
            setAlerts((current) => current.filter((item) => item.id !== resolvedId));
          } else if (event.event === 'topology.changed') {
            void api<Topology>('/topology').then(setTopology).catch(() => undefined);
          } else if (event.event === 'reconciliation.updated') {
            void api<{ rapport: ReconciliationReport | null }>('/reconciliation').then((result) => setReconciliation(result.rapport)).catch(() => undefined);
          } else if (event.event === 'operation.updated' && user.role !== 'observateur') {
            void api<{ items: Operation[] }>('/operations').then((result) => setOperations(result.items)).catch(() => undefined);
          }
        } catch { /* Ignore malformed messages from the event stream. */ }
      };
      socket.onclose = () => {
        setRealtime(false);
        if (!stopped) { retryTimer = window.setTimeout(connect, retryDelay); retryDelay = Math.min(retryDelay * 2, 30_000); }
      };
      socket.onerror = () => socket?.close();
    };
    connect();
    return () => { stopped = true; window.clearTimeout(retryTimer); socket?.close(); setRealtime(false); };
  }, [user]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => { if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); setShowCommand((value) => !value); } if (event.key === 'Escape') setShowCommand(false); };
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey);
  }, []);
  if (loading) return <div className="loading-screen"><span className="brand-mark">S</span><div className="skeleton-line" /></div>;
  if (!user) return <Login onLogin={setUser} />;
  if (user.doit_changer_mot_de_passe) return <ChangePassword user={user} onDone={setUser} />;
  const permitted = navigation.filter((item) => !item.roles || item.roles.includes(user.role));
  const roleLabel = user.role === 'administrateur' ? 'Administrateur' : user.role === 'operateur' ? 'Opérateur' : 'Observateur';
  const onCreateMachine = async (input: MachineInput): Promise<void> => { await mutate('/topology/machines', input); };
  const onMachineState = async (id: string, action: 'start' | 'stop'): Promise<void> => { await mutate(`/topology/machines/${id}/${action}`, {}); };
  const onProbe = async (src: string, dst: string): Promise<{ allowed: boolean; reason?: string }> => api(`/connectivity/probe?src=${encodeURIComponent(src)}&dst=${encodeURIComponent(dst)}`);
  const onPreviewIsolation = async (machineId: string): Promise<{ impact: Array<{ src: string; dst: string; avant: boolean; apres: boolean }>; violations: Array<{ code: string; rules: string[] }> }> => api('/policies/preview', { method: 'POST', headers: { 'x-csrf-token': await csrf() }, body: JSON.stringify({ code: 'isolation', parametres: { machines: [machineId], mode: 'totale' } }) });
  const onApplyIsolation = async (machineId: string): Promise<void> => { await mutate('/policies/apply', { code: 'isolation', parametres: { machines: [machineId], mode: 'totale' } }); };
  const onRollback = async (id: string): Promise<void> => { await mutate(`/operations/${id}/rollback`, {}); };
  const onReconcile = async (): Promise<ReconciliationReport> => { const result = await mutate<{ rapport: ReconciliationReport }>('/reconciliation/run', {}); setReconciliation(result.rapport); return result.rapport; };
  const onFixDrift = async (): Promise<void> => { await mutate('/reconciliation/fix', {}); };
  return <div className="app-shell">
    <aside className="sidebar">
      <div className="brand-lockup"><span className="brand-mark">S</span><span><strong>atelier</strong><small>SDN · orchestration</small></span></div>
      <div className="sidebar-label">ESPACE DE TRAVAIL</div>
      <nav>{permitted.map((item) => <button key={item.page} className={`nav-item ${page === item.page ? 'active' : ''}`} onClick={() => setPage(item.page)}><span className="nav-icon">{item.icon}</span>{item.label}{item.page === 'monitoring' && <span className="live-dot" />}</button>)}</nav>
      <div className="sidebar-bottom"><div className="host-card"><span className="host-icon">⌂</span><span><b>hote-sim-01</b><small><i className="status-dot" /> Simulateur actif</small></span><span className="more">···</span></div><button className="nav-item" onClick={() => setPage('profile')}><span className="avatar">{user.nom.slice(0, 1)}</span><span className="profile-copy"><b>{user.nom}</b><small>{roleLabel}</small></span><span className="more">⌄</span></button></div>
    </aside>
    <main className="main-area">
      <header className="topbar"><div className="breadcrumb"><span>Réseau</span><b>›</b><strong>{navigation.find((item) => item.page === page)?.label ?? 'Profil'}</strong></div><div className="topbar-actions"><button className="search-shortcut" onClick={() => setShowCommand(true)}><span>⌕</span> Rechercher <kbd>⌘ K</kbd></button><span className="connection"><i className="live-dot" /> En direct</span><button className="icon-button" aria-label="Changer de thème" onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}>{theme === 'light' ? '☾' : '☼'}</button><button className="avatar top-avatar" title={`${user.nom} · ${roleLabel}`}>{user.nom.slice(0, 1)}</button></div></header>
      <section className="page-content"><PageContent page={page} topology={topology} summary={summary} role={user.role} name={user.nom} operations={operations} metricsHistory={metricsHistory} alerts={alerts} reconciliation={reconciliation} realtime={realtime} onReconcile={onReconcile} onFixDrift={onFixDrift} onNavigate={setPage} onCreateMachine={onCreateMachine} onMachineState={onMachineState} onProbe={onProbe} onPreviewIsolation={onPreviewIsolation} onApplyIsolation={onApplyIsolation} onRollback={onRollback} /></section>
    </main>
    {showCommand && <div className="command-overlay" role="presentation" onClick={() => setShowCommand(false)}><div className="command-box" role="dialog" aria-modal="true" aria-label="Palette de commandes" onClick={(event) => event.stopPropagation()}><div className="command-search">⌕<input autoFocus placeholder="Aller à une page ou une action…" /></div>{permitted.map((item) => <button key={item.page} onClick={() => { setPage(item.page); setShowCommand(false); }}><span>{item.icon}</span>{item.label}<kbd>Entrée</kbd></button>)}<div className="command-footer">↑ ↓ naviguer <span>ESC fermer</span></div></div></div>}
  </div>;
}

function Login({ onLogin }: { onLogin: (user: User) => void }): React.JSX.Element {
  const [email, setEmail] = useState('admin@sdn.local'); const [password, setPassword] = useState(''); const [visible, setVisible] = useState(false); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const submit = async (event: React.FormEvent): Promise<void> => { event.preventDefault(); setBusy(true); setError(''); try { const token = await csrf(); const response = await fetch('/api/v1/auth/login', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json', 'x-csrf-token': token }, body: JSON.stringify({ email, password }) }); if (!response.ok) throw new Error('Adresse ou mot de passe incorrect.'); const result = await response.json() as { user: User }; onLogin(result.user); } catch { setError('Adresse ou mot de passe incorrect.'); } finally { setBusy(false); } };
  return <main className="login-layout"><div className="login-art"><div className="brand-lockup"><span className="brand-mark">S</span><span><strong>atelier</strong><small>SDN · orchestration</small></span></div><div className="network-illustration"><svg viewBox="0 0 600 430" role="img" aria-label="Maillage de réseau"><defs><radialGradient id="node" cx="50%" cy="50%"><stop stopColor="#ff954f" stopOpacity=".65"/><stop offset="1" stopColor="#ff954f" stopOpacity="0"/></radialGradient></defs><g className="network-lines">{[[70,150,250,90],[250,90,450,150],[70,150,180,300],[180,300,360,240],[360,240,450,150],[360,240,520,330],[180,300,360,240],[250,90,360,240],[70,150,360,240],[450,150,520,330]].map(([x1,y1,x2,y2], i) => <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} />)}</g>{[[70,150],[250,90],[450,150],[180,300],[360,240],[520,330]].map(([cx,cy],i)=><g key={i}><circle cx={cx} cy={cy} r="28" fill="url(#node)"/><circle className={i===4?'node pulse':'node'} cx={cx} cy={cy} r="5"/></g>)}</svg></div><div className="login-message"><span className="eyebrow">LE RÉSEAU, EN UN SEUL ENDROIT</span><h1>Piloter son réseau,<br/><em>simplement.</em></h1><p>Visualisez votre infrastructure, orchestrez les règles et gardez le contrôle à chaque étape.</p><div className="login-proof"><span><i className="status-dot"/> État synchronisé</span><span>OpenFlow 1.3</span></div></div><div className="login-copyright">© 2026 Atelier SDN <span>Conçu pour les réseaux qui évoluent.</span></div></div><div className="login-form-area"><div className="login-card"><div className="login-welcome"><span className="eyebrow">ESPACE ADMINISTRATEUR</span><h2>Ravi de vous revoir.</h2><p>Connectez-vous pour accéder à votre réseau.</p></div><form onSubmit={(event) => void submit(event)}><label>Adresse e-mail<input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required /></label><label>Mot de passe<div className="password-input"><input type={visible ? 'text' : 'password'} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required/><button type="button" onClick={() => setVisible(!visible)} aria-label={visible ? 'Masquer' : 'Afficher'}>{visible ? 'Masquer' : 'Afficher'}</button></div></label>{error && <div className="form-error" role="alert">{error}</div>}<button className="primary-button login-submit" disabled={busy}>{busy ? <><span className="button-spinner"/> Connexion…</> : <>Se connecter <span>→</span></>}</button></form><div className="login-note"><span className="lock-icon">◉</span> Connexion sécurisée <span className="note-dot">·</span> Accès réservé</div></div><div className="login-foot">Besoin d’aide ? <a href="mailto:admin@sdn.local">Contacter l’administrateur</a></div></div></main>;
}

function ChangePassword({ user, onDone }: { user: User; onDone: (user: User) => void }): React.JSX.Element {
  const [current, setCurrent] = useState(''); const [next, setNext] = useState(''); const [error, setError] = useState('');
  const submit = async (event: React.FormEvent): Promise<void> => { event.preventDefault(); try { const token = await csrf(); const result = await api<{ user: User }>('/auth/change-password', { method: 'POST', headers: { 'x-csrf-token': token }, body: JSON.stringify({ currentPassword: current, newPassword: next }) }); onDone(result.user); } catch { setError('Impossible de modifier le mot de passe. Vérifiez le mot de passe actuel et les 12 caractères minimum.'); } };
  return <main className="password-gate"><div className="login-card"><span className="eyebrow">PREMIÈRE CONNEXION</span><h2>Choisissez un nouveau mot de passe.</h2><p>Votre compte {user.email} utilise un mot de passe temporaire.</p><form onSubmit={(event) => void submit(event)}><label>Mot de passe actuel<input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} required /></label><label>Nouveau mot de passe<input type="password" minLength={12} value={next} onChange={(e) => setNext(e.target.value)} required /></label>{error && <div className="form-error">{error}</div>}<button className="primary-button">Enregistrer le nouveau mot de passe</button></form></div></main>;
}

function PageContent({ page, topology, summary, role, name, operations, metricsHistory, alerts, reconciliation, realtime, onReconcile, onFixDrift, onNavigate, onCreateMachine, onMachineState, onProbe, onPreviewIsolation, onApplyIsolation, onRollback }: { page: Page; topology: Topology; summary: Summary; role: User['role']; name: string; operations: Operation[]; metricsHistory: MetricSample[]; alerts: Alert[]; reconciliation: ReconciliationReport | null; realtime: boolean; onReconcile: () => Promise<ReconciliationReport>; onFixDrift: () => Promise<void>; onNavigate: (page: Page) => void; onCreateMachine: (input: MachineInput) => Promise<void>; onMachineState: (id: string, action: 'start' | 'stop') => Promise<void>; onProbe: (src: string, dst: string) => Promise<{ allowed: boolean; reason?: string }>; onPreviewIsolation: (id: string) => Promise<{ impact: Array<{ src: string; dst: string; avant: boolean; apres: boolean }>; violations: Array<{ code: string; rules: string[] }> }>; onApplyIsolation: (id: string) => Promise<void>; onRollback: (id: string) => Promise<void> }): React.JSX.Element {
  if (page === 'dashboard') return <Dashboard topology={topology} summary={summary} metrics={metricsHistory} role={role} name={name} onNavigate={onNavigate} />;
  if (page === 'topology') return <TopologyPage topology={topology} role={role} onCreateMachine={onCreateMachine} />;
  if (page === 'machines') return <MachinesPage topology={topology} role={role} onCreateMachine={onCreateMachine} onMachineState={onMachineState} onProbe={onProbe} />;
  if (page === 'policies') return <PoliciesPage topology={topology} role={role} onPreview={onPreviewIsolation} onApply={onApplyIsolation} />;
  if (page === 'operations') return <OperationsPage operations={operations} onRollback={onRollback} />;
  if (page === 'monitoring') return <MonitoringPage summary={summary} metrics={metricsHistory} alerts={alerts} reconciliation={reconciliation} realtime={realtime} canOperate={role !== 'observateur'} onReconcile={onReconcile} onFixDrift={onFixDrift} />;
  if (page === 'users') return <UsersPage />;
  if (page === 'audit') return <AuditPage />;
  const labels: Record<Exclude<Page, 'dashboard'|'topology'|'machines'>, string> = { flows: 'Règles de circulation', policies: 'Modèles de politiques', operations: 'Opérations', monitoring: 'Supervision du réseau', users: 'Utilisateurs', audit: 'Journal d’audit', profile: 'Votre profil' };
  const descriptions: Record<Exclude<Page, 'dashboard'|'topology'|'machines'>, string> = { flows: 'Définissez et prévisualisez les règles OpenFlow de votre réseau.', policies: 'Appliquez une politique réseau à partir de modèles prêts à l’emploi.', operations: 'Suivez les changements demandés et leur retour arrière.', monitoring: 'Surveillez les débits, les équipements et les alertes.', users: 'Gérez les comptes et les rôles de la plateforme.', audit: 'Consultez les actions et vérifiez l’intégrité du journal.', profile: 'Gérez votre session et vos préférences.' };
  const label = labels[page as keyof typeof labels] ?? 'Espace de travail';
  return <><PageHeading eyebrow="ATELIER SDN" title={label} description={descriptions[page as keyof typeof descriptions]} /><div className="feature-placeholder"><span className="placeholder-icon">✦</span><h3>Votre réseau, prêt à évoluer.</h3><p>Cette section est reliée au socle de supervision. Les workflows complets sont en cours d’implémentation.</p><button className="secondary-button" onClick={() => onNavigate('topology')}>Voir la topologie <span>→</span></button></div></>;
}

function MonitoringPage({ summary, metrics, alerts, reconciliation, realtime, canOperate, onReconcile, onFixDrift }: { summary: Summary; metrics: MetricSample[]; alerts: Alert[]; reconciliation: ReconciliationReport | null; realtime: boolean; canOperate: boolean; onReconcile: () => Promise<ReconciliationReport>; onFixDrift: () => Promise<void> }): React.JSX.Element {
  const [busy, setBusy] = useState(false); const [feedback, setFeedback] = useState('');
  const max = Math.max(1, ...metrics.map((item) => item.debit_total_bps));
  const points = metrics.map((item, index) => `${metrics.length < 2 ? 50 : (index / (metrics.length - 1)) * 760},${125 - (item.debit_total_bps / max) * 100}`).join(' ');
  const actualDrifts = reconciliation?.ecarts.filter((item) => item.kind !== 'NON_GERE') ?? [];
  const canFix = actualDrifts.length > 0 && actualDrifts.every((item) => item.corrigeable);
  const compare = async (): Promise<void> => { setBusy(true); setFeedback(''); try { const result = await onReconcile(); setFeedback(`Comparaison terminée · ${result.total} écart(s).`); } catch { setFeedback('La comparaison a échoué. Vérifiez la disponibilité des adaptateurs.'); } finally { setBusy(false); } };
  const fix = async (): Promise<void> => { setBusy(true); setFeedback(''); try { await onFixDrift(); setFeedback('Correction mise en file. La page se mettra à jour à la fin de l’opération.'); } catch { setFeedback('Impossible de mettre la correction en file.'); } finally { setBusy(false); } };
  return <><PageHeading eyebrow="OBSERVABILITÉ · DERNIÈRE HEURE" title="Supervision" description="Suivez le trafic mesuré, les équipements connectés et les alertes actives." action={<div className="heading-actions"><span className={`realtime-badge ${realtime ? 'connected' : ''}`}><i />{realtime ? 'Temps réel actif' : 'Reconnexion…'}</span>{canOperate && <button className="secondary-button" onClick={() => void compare()} disabled={busy}>{busy ? 'Comparaison…' : 'Comparer maintenant'}</button>}</div>} />
    <section className="monitoring-stat-grid"><article className="panel monitoring-stat"><span className="eyebrow">TRAFIC MESURÉ</span><strong>{(summary.debit_total_bps / 1_000_000).toFixed(2)} <small>Mbps</small></strong><span>Somme des débits entrants et sortants</span></article><article className="panel monitoring-stat"><span className="eyebrow">SWITCHS CONNECTÉS</span><strong>{summary.switches_connectes}</strong><span>Connexions OpenFlow actives</span></article><article className="panel monitoring-stat"><span className="eyebrow">MACHINES ACTIVES</span><strong>{summary.machines_actives}</strong><span>Machines en état démarré</span></article><article className="panel monitoring-stat"><span className="eyebrow">RÈGLES ACTIVES</span><strong>{summary.regles_actives}</strong><span>Règles présentes dans l’état voulu</span></article></section>
    <section className="monitoring-layout"><article className="panel monitoring-chart-panel"><div className="panel-heading"><div><span className="eyebrow">DÉBIT CUMULÉ</span><h2>Évolution sur 60 minutes</h2></div><span className="sample-count">{metrics.length} mesures</span></div>{metrics.length > 1 ? <svg className="monitoring-chart" viewBox="0 0 760 140" role="img" aria-label="Historique du débit réseau"><defs><linearGradient id="metric-fill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#b76343" stopOpacity=".28"/><stop offset="1" stopColor="#b76343" stopOpacity="0"/></linearGradient></defs><polyline points={`0,125 ${points} 760,125`} fill="url(#metric-fill)" stroke="none"/><polyline points={points} fill="none" stroke="#b76343" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" /></svg> : <div className="monitoring-empty">Les mesures apparaîtront après les premières collectes.</div>}<div className="chart-axis"><span>−60 min</span><span>−30 min</span><span>Maintenant</span></div></article>
      <article className="panel alerts-panel"><div className="panel-heading"><div><span className="eyebrow">ÉTAT DES INCIDENTS</span><h2>Alertes ouvertes</h2></div><span className="alert-count">{alerts.length}</span></div>{alerts.length ? <ul className="alert-list">{alerts.map((alert) => <li key={alert.id} className={alert.gravite}><span className="alert-marker">!</span><span><strong>{alert.code === 'SWITCH_DISCONNECTED' ? 'Switch déconnecté' : alert.code === 'VM_CRASHED' ? 'Machine arrêtée' : alert.code === 'DRIFT_DETECTED' ? 'Dérive détectée' : 'Lien indisponible'}</strong><small>{alert.message}</small><small>{new Date(alert.ouverte_le).toLocaleTimeString('fr-FR')}</small></span></li>)}</ul> : <div className="monitoring-empty alerts-empty"><span>✓</span><strong>Aucune alerte active</strong><small>Les alertes réseau se fermeront après rétablissement.</small></div>}</article></section>
    <section className="panel reconcile-panel"><div className="panel-heading"><div><span className="eyebrow">ÉTAT VOULU ↔ ÉTAT OBSERVÉ</span><h2>Réconciliation</h2></div><span className={`reconcile-state ${reconciliation?.total ? 'has-drift' : ''}`}>{reconciliation ? `${reconciliation.total} écart(s)` : 'Aucune comparaison'}</span></div>{!reconciliation ? <p className="monitoring-empty reconcile-empty">Lancez une comparaison pour vérifier l’état réel du réseau.</p> : reconciliation.total === 0 ? <p className="reconcile-clean"><i className="status-dot"/>Aucun écart détecté · dernière comparaison {new Date(reconciliation.fin).toLocaleTimeString('fr-FR')}</p> : <><ul className="drift-list">{actualDrifts.slice(0, 6).map((item) => <li key={`${item.type}:${item.id}`}><span className="drift-kind">{item.kind}</span><span><strong>{item.type} · {item.id.slice(0, 12)}</strong><small>{item.details}</small></span><small>{item.corrigeable ? 'Corrigeable' : 'Correction indisponible'}</small></li>)}</ul>{actualDrifts.length > 6 && <small className="drift-more">et {actualDrifts.length - 6} autre(s) écart(s)</small>}{canOperate && <div className="reconcile-actions">{canFix ? <button className="primary-button" onClick={() => void fix()} disabled={busy}>Corriger les écarts</button> : <small>Certains écarts demandent une action adaptateur non disponible.</small>}</div>}</>}{feedback && <p className="form-feedback" role="status">{feedback}</p>}</section>
    <div className="monitoring-footnote"><span><i className={realtime ? 'status-dot' : 'vm-status-dot'} />Collecte toutes les 15 secondes</span><span>Rétention des mesures · 24 heures</span></div>
  </>;
}

function PageHeading({ eyebrow, title, description, action }: { eyebrow: string; title: string; description: string; action?: React.ReactNode }): React.JSX.Element { return <div className="page-heading"><div><span className="eyebrow">{eyebrow}</span><h1>{title}</h1><p>{description}</p></div>{action}</div>; }
function Dashboard({ topology, summary, metrics, role, name, onNavigate }: { topology: Topology; summary: Summary; metrics: MetricSample[]; role: User['role']; name: string; onNavigate: (page: Page) => void }): React.JSX.Element {
  const today = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date()).toLocaleUpperCase('fr-FR');
  const stats = [{ label: 'Machines actives', value: summary.machines_actives, meta: 'sur 6 machines', icon: '▤', trend: '+1,2%' }, { label: 'Switchs connectés', value: summary.switches_connectes, meta: 'OpenFlow 1.3', icon: '⌘', trend: 'Stable' }, { label: 'Règles actives', value: summary.regles_actives, meta: 'sur 3 switchs', icon: '⇄', trend: '+2 cette semaine' }, { label: 'Alertes ouvertes', value: summary.alertes_ouvertes, meta: 'Aucune critique', icon: '♧', trend: 'Tout va bien' }];
  return <><div className="welcome-row"><div><span className="eyebrow">{today} <i className="tiny-spark">✳</i> ESPACE SIMULÉ</span><h1>Bonjour, {name.split(' ')[0]} <span className="wave">✦</span></h1><p>Voici ce qui se passe sur votre réseau aujourd’hui.</p></div><button className="primary-button" onClick={() => onNavigate('topology')}><span>⌘</span> Explorer la topologie <span>↗</span></button></div>
    <section className="stat-grid">{stats.map((stat, index) => <article className={`stat-card stat-${index}`} key={stat.label}><div className="stat-top"><span>{stat.label}</span><span className="stat-icon">{stat.icon}</span></div><div className="stat-number">{stat.value}<small>{stat.label === 'Switchs connectés' ? '/3' : ''}</small></div><div className="stat-meta"><span className={index === 3 ? 'good-text' : 'trend'}>{index === 3 ? '✓ ' : '↗ '}{stat.trend}</span><span>{stat.meta}</span></div></article>)}</section>
    <section className="dashboard-grid"><article className="panel traffic-panel"><div className="panel-heading"><div><span className="eyebrow">TRAFIC DU RÉSEAU</span><h2>Un réseau qui circule.</h2></div><span className="sample-count">{metrics.length} mesures · 60 min</span></div><div className="traffic-summary"><strong>{(summary.debit_total_bps / 1_000_000).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} <small>Mbps</small></strong><span className="trend">{(summary.tendances?.debit ?? 0) >= 0 ? '↗' : '↘'} {Math.abs(summary.tendances?.debit ?? 0).toLocaleString('fr-FR')}% <i>sur l’heure</i></span></div><TrafficChart samples={metrics} /></article><article className="panel sync-panel"><div className="panel-heading"><div><span className="eyebrow">ÉTAT DU RÉSEAU</span><h2>État du réseau.</h2></div><span className="sync-icon">{summary.alertes_ouvertes ? '!' : '✓'}</span></div><div className="sync-status"><div className="sync-ring">{summary.alertes_ouvertes ? '!' : '✓'}</div><div><strong>{summary.alertes_ouvertes ? `${summary.alertes_ouvertes} alerte(s) active(s)` : 'Aucune alerte active'}</strong><p>État observé des switchs et des liens.</p></div></div><div className="sync-foot"><span><i className={summary.alertes_ouvertes ? 'vm-status-dot' : 'status-dot'}/> Collecte active</span><button className="text-button" onClick={() => onNavigate('monitoring')}>Supervision <span>→</span></button></div></article></section>
    <section className="dashboard-grid lower-grid"><article className="panel topology-preview"><div className="panel-heading"><div><span className="eyebrow">TOPOLOGIE</span><h2>Le réseau en un coup d’œil.</h2></div><button className="text-button" onClick={() => onNavigate('topology')}>Explorer <span>→</span></button></div><MiniTopology topology={topology} /></article><article className="panel operations-panel"><div className="panel-heading"><div><span className="eyebrow">ACTIVITÉ RÉCENTE</span><h2>Les dernières opérations.</h2></div>{role !== 'observateur' && <button className="text-button" onClick={() => onNavigate('operations')}>Tout voir <span>→</span></button>}</div>{role === 'observateur' ? <div className="observer-note">L’historique des opérations est réservé aux opérateurs.</div> : <div className="empty-operations"><span className="empty-clock">◷</span><div><strong>Tout est calme pour le moment.</strong><p>Les changements demandés apparaîtront ici.</p></div></div>}</article></section>
  </>;
}
function TrafficChart({ samples }: { samples: MetricSample[] }): React.JSX.Element {
  if (samples.length < 2) return <div className="chart-wrap chart-empty">Le graphique se remplit à mesure que les compteurs sont collectés.</div>;
  const values = samples.map((sample) => sample.debit_total_bps / 1_000_000);
  const floor = Math.min(...values); const ceiling = Math.max(...values); const span = Math.max(0.05, ceiling - floor);
  const points = values.map((value, index) => `${index * (680 / (values.length - 1))},${150 - ((value - floor) / span) * 132}`).join(' ');
  const times = Array.from({ length: 6 }, (_, index) => {
    const sampleIndex = Math.round(index * (samples.length - 1) / 5);
    return new Date(samples[sampleIndex]?.collected_at ?? Date.now()).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  });
  return <div className="chart-wrap"><svg viewBox="0 0 680 160" preserveAspectRatio="none" role="img" aria-label="Débit réseau mesuré sur les 60 dernières minutes"><defs><linearGradient id="trafficFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#f58c4c" stopOpacity=".27"/><stop offset="100%" stopColor="#f58c4c" stopOpacity="0"/></linearGradient></defs><path d={`M ${points} L 680,160 L 0,160 Z`} fill="url(#trafficFill)"/><polyline points={points} fill="none" stroke="#d8763e" strokeWidth="2.3" vectorEffect="non-scaling-stroke"/><circle cx="680" cy={150 - ((values.at(-1)! - floor) / span) * 132} r="4" fill="#d8763e" stroke="white" strokeWidth="2"/></svg><div className="chart-grid"><span>{ceiling.toFixed(2)} Mbps</span><span>{(floor + span * .75).toFixed(2)} Mbps</span><span>{(floor + span * .5).toFixed(2)} Mbps</span><span>{(floor + span * .25).toFixed(2)} Mbps</span><span>{floor.toFixed(2)} Mbps</span></div><div className="chart-labels">{times.map((time, index) => <span key={`${time}-${index}`}>{time}</span>)}</div></div>;
}

function MiniTopology({ topology }: { topology: Topology }): React.JSX.Element {
  const width = Math.max(430, 20 + topology.switches.length * 216);
  return <div className="mini-flow"><svg viewBox={`0 0 ${width} 280`} preserveAspectRatio="xMidYMid meet" role="img" aria-label={`${topology.switches.length} switchs et ${topology.machines.length} machines`}>
    {topology.switches.slice(0, -1).map((sw, index) => <g key={`edge-${sw.id}`}><path className="network-edge" d={`M ${14 + index * 216 + 198} 75 C ${218 + index * 216} 75, ${218 + index * 216} 75, ${232 + index * 216} 75`} /><text className="link-label" x={216 + index * 216} y="63">{topology.liens[index]?.debit_mbps ?? 8.4} Mbps</text></g>)}
    {topology.switches.map((sw, index) => {
      const x = 14 + index * 216;
      const machines = topology.machines.filter((vm) => vm.switch_id === sw.id).slice(0, 2);
      return <g key={sw.id} transform={`translate(${x} 14)`}>
        <rect className="host-box" x="0" y="0" width="198" height="250" rx="16" />
        <text className="host-title" x="12" y="18">HÔTE · SDN-SIM-01</text>
        <rect className="switch-box" x="10" y="28" width="178" height="50" rx="11" />
        <circle className="switch-symbol-bg" cx="30" cy="53" r="12" />
        <text className="switch-symbol" x="30" y="57" textAnchor="middle">⌘</text>
        <text className="switch-title" x="49" y="50">{sw.nom}</text>
        <circle className="online-dot" cx="52" cy="63" r="3" />
        <text className="micro-label" x="60" y="66">Connecté</text>
        <text className="micro-label" x="176" y="43" textAnchor="end">{sw.nombre_regles ?? 3} règles</text>
        {machines.map((vm, row) => <g key={vm.id} transform={`translate(12 ${96 + row * 63})`}>
          <rect className="machine-box" width="174" height="52" rx="10" />
          <rect className="machine-symbol-bg" x="8" y="13" width="26" height="26" rx="8" />
          <text className="machine-symbol" x="21" y="31" textAnchor="middle">▤</text>
          <text className="machine-title" x="42" y="23">{vm.nom}</text>
          <text className="micro-label mono-svg" x="42" y="37">{vm.ip}</text>
          <circle className="online-dot" cx="160" cy="26" r="3" />
        </g>)}
      </g>;
    })}
  </svg></div>;
}
function TopologyPage({ topology, role, onCreateMachine }: { topology: Topology; role: User['role']; onCreateMachine: (input: MachineInput) => Promise<void> }): React.JSX.Element {
  const canEdit = role !== 'observateur';
  return <><PageHeading eyebrow="VOTRE RÉSEAU · ÉTAT EN DIRECT" title="Topologie" description="Le plan de votre réseau, tel qu’il existe sur le terrain." action={<div className="heading-actions">{canEdit && <button className="primary-button" onClick={() => document.getElementById('machine-creation')?.scrollIntoView({ behavior: 'smooth' })}>＋ Ajouter une machine</button>}</div>} /><div className="topology-toolbar"><div className="topology-breadcrumb"><span>hote-sim-01</span><b>/</b><strong>br-int</strong></div><div><span className="toolbar-stat"><i className="status-dot"/> {topology.switches.length} switchs</span><span className="toolbar-stat"><i className="vm-status-dot"/> {topology.machines.length} machines</span><span className="toolbar-divider"/><span className="toolbar-stat">État voulu ↔ réel</span></div></div><div className="topology-canvas"><MiniTopology topology={topology}/><div className="canvas-legend"><span><i className="status-dot"/> Actif</span><span><i className="legend-line"/> Lien actif</span><span><i className="legend-hatched"/> Écart de synchronisation</span></div><div className="canvas-scale">−　100%　＋</div></div><div className="topology-footnote"><span>État voulu <b>↔</b> état réel</span><span>Rafraîchissement · 2 secondes</span></div><MachineCreation topology={topology} onCreate={onCreateMachine} /></>;
}
function MachinesPage({ topology, role, onCreateMachine, onMachineState, onProbe }: { topology: Topology; role: User['role']; onCreateMachine: (input: MachineInput) => Promise<void>; onMachineState: (id: string, action: 'start' | 'stop') => Promise<void>; onProbe: (src: string, dst: string) => Promise<{ allowed: boolean; reason?: string }> }): React.JSX.Element {
  const [feedback, setFeedback] = useState('');
  const run = async (task: () => Promise<void>): Promise<void> => { try { await task(); setFeedback('Opération envoyée. Son état apparaît dans Opérations.'); } catch (error) { setFeedback(error instanceof Error ? error.message : 'La requête a échoué.'); } };
  return <><PageHeading eyebrow={`ÉQUIPEMENTS · ${topology.machines.length} MACHINES`} title="Machines" description="Les machines virtuelles de votre infrastructure." action={role === 'observateur' ? undefined : <button className="primary-button" onClick={() => document.getElementById('machine-creation')?.scrollIntoView({ behavior: 'smooth' })}>＋ Nouvelle machine</button>} /><div className="panel table-panel"><div className="table-toolbar"><div className="search-field">⌕ <input placeholder="Rechercher une machine…" /></div><span>{feedback}</span></div><table><thead><tr><th>Nom</th><th>État</th><th>Switch</th><th>Adresse IP</th><th>Ressources</th><th>Actions</th></tr></thead><tbody>{topology.machines.map((vm) => <tr key={vm.id}><td><span className="table-machine"><span className="table-vm-icon">▤</span><span><strong>{vm.nom}</strong><small>{vm.mac}</small></span></span></td><td><span className="status-pill"><i className={vm.etat === 'demarree' ? 'status-dot' : 'vm-status-dot'}/>{vm.etat === 'demarree' ? 'Démarrée' : 'Arrêtée'}</span></td><td><span className="mono">{topology.switches.find((sw) => sw.id === vm.switch_id)?.nom ?? '—'}</span></td><td className="mono">{vm.ip ?? '—'}</td><td>2 vCPU · 2 Go</td><td>{role === 'observateur' ? 'Lecture seule' : <div className="row-actions"><button className="secondary-button" onClick={() => void run(() => onMachineState(vm.id, vm.etat === 'demarree' ? 'stop' : 'start'))}>{vm.etat === 'demarree' ? 'Arrêter' : 'Démarrer'}</button><button className="secondary-button" onClick={() => void (async () => { const result = await onProbe(vm.id, topology.machines.find((item) => item.id !== vm.id)?.id ?? vm.id); setFeedback(result.allowed ? 'Test : connectivité autorisée.' : `Test : bloqué (${result.reason ?? 'inconnu'}).`); })()}>Tester</button></div>}</td></tr>)}</tbody></table><div className="table-footer">Affichage de <b>{topology.machines.length}</b> machines</div></div>{role !== 'observateur' && <MachineCreation topology={topology} onCreate={onCreateMachine} />}</>;
}

function MachineCreation({ topology, onCreate }: { topology: Topology; onCreate: (input: MachineInput) => Promise<void> }): React.JSX.Element {
  const [name, setName] = useState('vm7'); const [switchId, setSwitchId] = useState(topology.switches[0]?.id ?? ''); const [busy, setBusy] = useState(false); const [message, setMessage] = useState('');
  const submit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault(); setBusy(true); setMessage('');
    try {
      await onCreate({ hote_id: topology.hotes[0]?.id ?? '', switch_id: switchId, nom: name, vcpu: 2, memoire_mo: 2048, disque_go: 20, image: 'debian-12' });
      setMessage(`${name} est en cours de création. Suivez son opération dans la page Opérations.`); setName('');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'La création a échoué.'); }
    finally { setBusy(false); }
  };
  return <section className="panel table-panel" id="machine-creation"><div className="panel-heading"><div><span className="eyebrow">NOUVELLE MACHINE</span><h2>Ajouter au réseau</h2></div></div><form className="machine-create-form" onSubmit={(event) => void submit(event)}><label>Nom<input value={name} onChange={(event) => setName(event.target.value)} pattern="[a-z][a-z0-9_-]{1,30}" minLength={2} maxLength={31} required /></label><label>Switch<select value={switchId} onChange={(event) => setSwitchId(event.target.value)} required>{topology.switches.map((sw) => <option value={sw.id} key={sw.id}>{sw.nom}</option>)}</select></label><button className="primary-button" disabled={busy || topology.switches.length === 0}>{busy ? 'Création…' : 'Créer la machine'}</button></form>{message && <p className="form-feedback" role="status">{message}</p>}</section>;
}

function PoliciesPage({ topology, role, onPreview, onApply }: { topology: Topology; role: User['role']; onPreview: (id: string) => Promise<{ impact: Array<{ src: string; dst: string; avant: boolean; apres: boolean }>; violations: Array<{ code: string; rules: string[] }> }>; onApply: (id: string) => Promise<void> }): React.JSX.Element {
  const [machineId, setMachineId] = useState(''); const [preview, setPreview] = useState<{ impact: Array<{ src: string; dst: string; avant: boolean; apres: boolean }>; violations: Array<{ code: string; rules: string[] }> } | null>(null); const [message, setMessage] = useState(''); const [busy, setBusy] = useState(false);
  useEffect(() => { if (!machineId && topology.machines[0]) setMachineId(topology.machines[0].id); }, [machineId, topology.machines]);
  const prepare = async (): Promise<void> => { setBusy(true); setMessage(''); try { setPreview(await onPreview(machineId)); } catch (error) { setMessage(error instanceof Error ? error.message : 'Aperçu indisponible.'); } finally { setBusy(false); } };
  const apply = async (): Promise<void> => { setBusy(true); try { await onApply(machineId); setMessage('Politique envoyée. Les changements apparaîtront dans Opérations.'); setPreview(null); } catch (error) { setMessage(error instanceof Error ? error.message : 'Application impossible.'); } finally { setBusy(false); } };
  return <><PageHeading eyebrow="COMPORTEMENT · POLITIQUES" title="Modèles" description="Prévisualisez les effets avant de modifier la circulation réseau." /><div className="policy-grid"><article className="panel policy-card"><span className="policy-symbol">◈</span><span className="eyebrow">MODÈLE · ISOLATION</span><h2>Isoler une machine</h2><p>Bloque les échanges entrants et sortants de la machine sélectionnée. Le réseau de gestion reste protégé.</p><label>Machine à isoler<select value={machineId} onChange={(event) => { setMachineId(event.target.value); setPreview(null); }}><option value="">Choisir une machine</option>{topology.machines.map((machine) => <option key={machine.id} value={machine.id}>{machine.nom} · {machine.ip}</option>)}</select></label>{role === 'observateur' ? <p>Action réservée aux opérateurs.</p> : <button className="primary-button" disabled={!machineId || busy} onClick={() => void prepare()}>{busy ? 'Calcul…' : 'Prévisualiser'}</button>}</article><article className="panel policy-card"><span className="policy-symbol">⇄</span><span className="eyebrow">MODÈLE · PARE-FEU</span><h2>Pare-feu simple</h2><p>Définition de règles entrantes et sortantes avec exceptions par protocole et port.</p><span className="status-pill">Aperçu disponible dans l’API</span></article><article className="panel policy-card"><span className="policy-symbol">⌁</span><span className="eyebrow">MODÈLE · DÉBIT</span><h2>Limitation de débit</h2><p>Limite le débit entrant ou sortant d’une machine à l’aide d’un meter OpenFlow.</p><span className="status-pill">Meters indisponibles en démonstration</span></article></div>{preview && <section className="panel table-panel policy-preview"><div className="panel-heading"><div><span className="eyebrow">APERÇU · IMPACT</span><h2>{preview.impact.length} relations réseau modifiées</h2></div><button className="primary-button" disabled={busy || preview.violations.length > 0} onClick={() => void apply()}>{busy ? 'Envoi…' : 'Appliquer l’isolation'}</button></div>{preview.violations.map((item) => <p className="form-error" key={item.code}>{item.code}</p>)}{preview.impact.length ? <ul className="impact-list">{preview.impact.slice(0, 12).map((item) => <li key={`${item.src}-${item.dst}`}><span>{topology.machines.find((machine) => machine.id === item.src)?.nom} ↔ {topology.machines.find((machine) => machine.id === item.dst)?.nom}</span><span>autorisé <b>→</b> bloqué</span></li>)}</ul> : <p>Aucun changement de connectivité détecté.</p>}</section>}{message && <p className="form-feedback" role="status">{message}</p>}</>;
}

function OperationsPage({ operations, onRollback }: { operations: Operation[]; onRollback: (id: string) => Promise<void> }): React.JSX.Element {
  const [message, setMessage] = useState('');
  const rollback = async (id: string): Promise<void> => { try { await onRollback(id); setMessage('Retour arrière demandé.'); } catch (error) { setMessage(error instanceof Error ? error.message : 'Retour arrière impossible.'); } };
  return <><PageHeading eyebrow="ACTIVITÉ DU RÉSEAU" title="Opérations" description="Chaque changement suit une validation, une application et une vérification." />{message && <p className="form-feedback" role="status">{message}</p>}<div className="panel table-panel"><table><thead><tr><th>Opération</th><th>Cible</th><th>État</th><th>Date</th><th>Action</th></tr></thead><tbody>{operations.map((item) => <tr key={item.id}><td><strong>{item.type.replaceAll('_', ' ')}</strong><small className="mono">{item.id.slice(0, 8)}</small></td><td>{item.cible_type} · {item.cible_id.slice(0, 8)}</td><td><span className="status-pill">{item.annulee_par_id ? 'Annulée' : item.statut}</span>{item.erreur && <small>{typeof item.erreur === 'string' ? item.erreur : item.erreur.detail}</small>}</td><td>{new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(item.cree_le))}</td><td>{item.type === 'appliquer_modele' && item.statut === 'appliquee' && !item.annulee_par_id && <button className="secondary-button" onClick={() => void rollback(item.id)}>Annuler</button>}</td></tr>)}</tbody></table>{operations.length === 0 && <div className="empty-operations"><strong>Aucune opération pour le moment.</strong><p>Les changements demandés apparaîtront ici.</p></div>}</div></>;
}

type AdminUser = { id: string; nom: string; email: string; role: User['role']; etat: 'actif' | 'desactive'; derniere_connexion: string | null };
function UsersPage(): React.JSX.Element {
  const [users, setUsers] = useState<AdminUser[]>([]); const [name, setName] = useState(''); const [email, setEmail] = useState(''); const [role, setRole] = useState<User['role']>('observateur'); const [message, setMessage] = useState('');
  const refresh = (): void => { void api<{ items: AdminUser[] }>('/users').then((result) => setUsers(result.items)).catch((error: unknown) => setMessage(error instanceof Error ? error.message : 'Comptes indisponibles.')); };
  useEffect(refresh, []);
  const create = async (event: React.FormEvent): Promise<void> => { event.preventDefault(); setMessage(''); try { const result = await mutate<{ user: AdminUser; mot_de_passe_initial: string }>('/users', { nom: name, email, role }); setMessage(`Compte créé. Mot de passe initial (à remettre à l’utilisateur) : ${result.mot_de_passe_initial}`); setName(''); setEmail(''); refresh(); } catch (error) { setMessage(error instanceof Error ? error.message : 'Création impossible.'); } };
  const changeRole = async (item: AdminUser, nextRole: User['role']): Promise<void> => { try { const token = await csrf(); await api(`/users/${item.id}`, { method: 'PATCH', headers: { 'x-csrf-token': token }, body: JSON.stringify({ role: nextRole }) }); refresh(); } catch (error) { setMessage(error instanceof Error ? error.message : 'Modification impossible.'); } };
  const toggle = async (item: AdminUser): Promise<void> => { try { const token = await csrf(); await api(`/users/${item.id}`, { method: 'PATCH', headers: { 'x-csrf-token': token }, body: JSON.stringify({ etat: item.etat === 'actif' ? 'desactive' : 'actif' }) }); refresh(); } catch (error) { setMessage(error instanceof Error ? error.message : 'Modification impossible.'); } };
  return <><PageHeading eyebrow="ACCÈS · ADMINISTRATION" title="Utilisateurs" description="Créez les comptes et attribuez les rôles de la plateforme." />{message && <p className="form-feedback" role="status">{message}</p>}<section className="panel table-panel"><div className="panel-heading"><div><span className="eyebrow">NOUVEAU COMPTE</span><h2>Inviter un utilisateur</h2></div></div><form className="machine-create-form" onSubmit={(event) => void create(event)}><label>Nom<input value={name} onChange={(event) => setName(event.target.value)} required minLength={2} maxLength={100}/></label><label>Adresse e-mail<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} required/></label><label>Rôle<select value={role} onChange={(event) => setRole(event.target.value as User['role'])}><option value="observateur">Observateur</option><option value="operateur">Opérateur</option><option value="administrateur">Administrateur</option></select></label><button className="primary-button">Créer le compte</button></form></section><div className="panel table-panel"><table><thead><tr><th>Nom</th><th>Adresse e-mail</th><th>Rôle</th><th>État</th><th>Action</th></tr></thead><tbody>{users.map((item) => <tr key={item.id}><td><strong>{item.nom}</strong></td><td>{item.email}</td><td><select aria-label={`Rôle de ${item.nom}`} value={item.role} onChange={(event) => void changeRole(item, event.target.value as User['role'])}><option value="observateur">Observateur</option><option value="operateur">Opérateur</option><option value="administrateur">Administrateur</option></select></td><td>{item.etat === 'actif' ? 'Actif' : 'Désactivé'}</td><td><button className="secondary-button" onClick={() => void toggle(item)}>{item.etat === 'actif' ? 'Désactiver' : 'Réactiver'}</button></td></tr>)}</tbody></table></div></>;
}

type AuditItem = { id: number; horodatage: string; auteur_email: string; action: string; cible_type: string; cible_id: string; resultat: string; hash_precedent: string; hash: string };
function AuditPage(): React.JSX.Element {
  const [items, setItems] = useState<AuditItem[]>([]); const [integrity, setIntegrity] = useState<{ valide: boolean; total: number; invalide_a?: number } | null>(null); const [message, setMessage] = useState('');
  const refresh = (): void => { void api<{ items: AuditItem[] }>('/audit').then((result) => setItems(result.items)).catch((error: unknown) => setMessage(error instanceof Error ? error.message : 'Journal indisponible.')); };
  useEffect(refresh, []);
  const verify = async (): Promise<void> => { setMessage(''); try { const result = await api<{ valide: boolean; total: number; invalide_a?: number }>('/audit/verify'); setIntegrity(result); } catch (error) { setMessage(error instanceof Error ? error.message : 'Vérification impossible.'); } };
  return <><PageHeading eyebrow="TRAÇABILITÉ · JOURNAL EN AJOUT SEUL" title="Journal d’audit" description="Les actions sont liées par empreinte et ne peuvent pas être modifiées par le compte applicatif." action={<button className="primary-button" onClick={() => void verify()}>Vérifier la chaîne</button>} />{integrity && <p className="form-feedback" role="status">{integrity.valide ? `Chaîne valide · ${integrity.total} entrées vérifiées.` : `Chaîne altérée à l’entrée ${integrity.invalide_a ?? '?'}.`}</p>}{message && <p className="form-feedback" role="alert">{message}</p>}<div className="panel table-panel"><table><thead><tr><th>Heure</th><th>Auteur</th><th>Action</th><th>Cible</th><th>Résultat</th><th>Empreinte</th></tr></thead><tbody>{items.map((item) => <tr key={item.id}><td>{new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'medium' }).format(new Date(item.horodatage))}</td><td>{item.auteur_email}</td><td>{item.action}</td><td>{item.cible_type} · {item.cible_id.slice(0, 10)}</td><td>{item.resultat}</td><td className="mono">{item.hash.slice(0, 14)}…</td></tr>)}</tbody></table>{items.length === 0 && <div className="empty-operations">Aucune entrée d’audit.</div>}</div></>;
}

export { App };
