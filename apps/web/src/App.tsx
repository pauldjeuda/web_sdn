import { useEffect, useState } from 'react';
import { api, csrf, send } from './http';
import { FlowsPage } from './FlowsPage';
import { PoliciesPage } from './PoliciesPage';
import { OperationsPage } from './OperationsPage';
import { UsersPage } from './UsersPage';
import { AuditPage } from './AuditPage';
import { ResourcesPage } from './ResourcesPage';
import { CreateAdmin, InstallingScreen, readSetup, type SetupState } from './SetupScreens';
import {
  Activity,
  Boxes,
  Home,
  ListChecks,
  Moon,
  Network,
  PackageCheck,
  ScrollText,
  Search,
  Shield,
  Shuffle,
  Sun,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { DeviceIcon } from './DeviceIcon';
import { machineModel } from './topology-layout';
import { Dashboard } from './Dashboard';
import { TopologyEditor, type EditorTopology } from './TopologyEditor';

type User = {
  id: string;
  nom: string;
  email: string;
  role: 'observateur' | 'operateur' | 'administrateur';
  doit_changer_mot_de_passe: boolean;
};
type Topology = {
  hotes: Array<{ id: string; nom: string; etat: string; mode?: string }>;
  switches: Array<{ id: string; nom: string; dpid: string; etat: string; nombre_regles: number }>;
  machines: Array<{
    id: string;
    nom: string;
    switch_id?: string;
    ip: string;
    mac: string;
    etat: string;
    vcpu: number;
    memoire_mo: number;
  }>;
  liens: Array<{
    id: string;
    src?: { dpid: string };
    dst?: { dpid: string };
    etat: string;
    debit_mbps: number | null;
  }>;
};
type Summary = {
  machines_actives: number;
  switches_connectes: number;
  regles_actives: number;
  alertes_ouvertes: number;
  operations_en_cours: number;
  debit_total_bps: number;
  tendances?: { machines: number | null; debit: number | null };
};
type MetricSample = Pick<
  Summary,
  'machines_actives' | 'switches_connectes' | 'regles_actives' | 'debit_total_bps'
> & { collected_at: string };
type Alert = {
  id: string;
  code: string;
  gravite: 'avertissement' | 'critique';
  cible_id: string;
  message: string;
  ouverte_le: string;
};
type ReconciliationReport = {
  id: string;
  host_id: string;
  debut: string;
  fin: string;
  total: number;
  ecarts: Array<{
    type: 'switch' | 'machine' | 'link' | 'flow';
    kind: 'MANQUANT' | 'DIVERGENT' | 'SUPPLEMENTAIRE' | 'NON_GERE';
    id: string;
    details: string;
    corrigeable: boolean;
  }>;
};
type Operation = {
  id: string;
  type: string;
  cible_type: string;
  cible_id: string;
  statut: string;
  cree_le: string;
  annulee_par_id: string | null;
  erreur?: { detail?: string } | string | null;
  parametres?: Record<string, unknown>;
};
type PortMetric = {
  dpid: string;
  port_no: number;
  switch_nom: string;
  port_nom: string;
  rx_bps: number;
  tx_bps: number;
  rx_errors: number;
  tx_errors: number;
  cible: { type: string; id: string; nom: string } | null;
};
type LinkMetric = {
  id: string;
  a: string | null;
  b: string | null;
  mesure: boolean;
  a_vers_b_bps: number | null;
  b_vers_a_bps: number | null;
  total_bps: number | null;
};
type MachineInput = {
  hote_id: string;
  switch_id: string;
  nom: string;
  vcpu: number;
  memoire_mo: number;
  disque_go: number;
  image: string;
};
type Page =
  | 'dashboard'
  | 'topology'
  | 'machines'
  | 'flows'
  | 'policies'
  | 'operations'
  | 'monitoring'
  | 'users'
  | 'audit'
  | 'resources'
  | 'profile';
const navigation: Array<{ page: Page; label: string; icon: LucideIcon; roles?: User['role'][] }> = [
  { page: 'dashboard', label: 'Accueil', icon: Home },
  { page: 'topology', label: 'Topologie', icon: Network },
  { page: 'machines', label: 'Machines', icon: Boxes },
  { page: 'flows', label: 'Règles', icon: Shuffle },
  { page: 'policies', label: 'Modèles', icon: Shield },
  {
    page: 'operations',
    label: 'Opérations',
    icon: ListChecks,
    roles: ['operateur', 'administrateur'],
  },
  { page: 'monitoring', label: 'Supervision', icon: Activity },
  { page: 'users', label: 'Utilisateurs', icon: Users, roles: ['administrateur'] },
  { page: 'audit', label: 'Journal', icon: ScrollText, roles: ['administrateur'] },
  { page: 'resources', label: 'Ressources', icon: PackageCheck, roles: ['administrateur'] },
];

async function mutate<T>(path: string, body: unknown): Promise<T> {
  return send<T>('POST', path, body);
}
function App(): React.JSX.Element {
  const [user, setUser] = useState<User | null>(null);
  const [page, setPage] = useState<Page>('dashboard');
  const [query, setQuery] = useState('');
  const [theme, setTheme] = useState(() => localStorage.getItem('sdn-theme') ?? 'light');
  const [topology, setTopology] = useState<Topology | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [metricsTick, setMetricsTick] = useState(0);
  const [operations, setOperations] = useState<Operation[]>([]);
  const [metricsHistory, setMetricsHistory] = useState<MetricSample[]>([]);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [reconciliation, setReconciliation] = useState<ReconciliationReport | null>(null);
  const [realtime, setRealtime] = useState(false);
  const [showCommand, setShowCommand] = useState(false);
  const [loading, setLoading] = useState(true);
  const [setup, setSetup] = useState<SetupState>({ kind: 'ready' });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('sdn-theme', theme);
  }, [theme]);
  useEffect(() => {
    void api<{ user: User }>('/auth/me')
      .then((result) => setUser(result.user))
      .catch(async () => {
        setUser(null);
        setSetup(await readSetup());
      })
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => {
    if (setup.kind !== 'installing') return;
    const timer = window.setInterval(() => {
      void readSetup().then(setSetup);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [setup.kind]);
  // Mode réel, première visite : si l'hôte n'est pas prêt, l'administrateur arrive directement sur les ressources à mettre en place.
  useEffect(() => {
    if (user?.role !== 'administrateur' || user.doit_changer_mot_de_passe) return;
    void api<{ mode: string; pret: boolean }>('/resources')
      .then((result) => {
        if (result.mode !== 'simulated' && !result.pret) setPage('resources');
      })
      .catch(() => undefined);
  }, [user]);
  useEffect(() => {
    if (!user) return;
    const refresh = (): void => {
      void api<Topology>('/topology')
        .then((value) => {
          setTopology(value);
          setLoadFailed(false);
        })
        .catch(() => setLoadFailed(true));
      void api<Summary>('/metrics/summary')
        .then(setSummary)
        .catch(() => undefined);
      if (user.role !== 'observateur')
        void api<{ items: Operation[] }>('/operations')
          .then((result) => setOperations(result.items))
          .catch(() => undefined);
    };
    refresh();
    // Le temps réel (WebSocket) pousse les changements ; l'interrogation périodique ne sert que de filet de sécurité.
    const interval = window.setInterval(refresh, realtime ? 30_000 : 3000);
    return () => window.clearInterval(interval);
  }, [user, realtime]);
  useEffect(() => {
    if (!user) return;
    const refresh = (): void => {
      void api<{ items: MetricSample[] }>('/metrics/history?minutes=60')
        .then((result) => setMetricsHistory(result.items))
        .catch(() => undefined);
      void api<{ items: Alert[] }>('/alerts')
        .then((result) => setAlerts(result.items))
        .catch(() => undefined);
      void api<{ rapport: ReconciliationReport | null }>('/reconciliation')
        .then((result) => setReconciliation(result.rapport))
        .catch(() => undefined);
    };
    refresh();
    const interval = window.setInterval(refresh, 15_000);
    return () => window.clearInterval(interval);
  }, [user]);
  useEffect(() => {
    setSummary((current) => current && { ...current, alertes_ouvertes: alerts.length });
  }, [alerts]);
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
      socket.onopen = () => {
        retryDelay = 1000;
        setRealtime(true);
      };
      socket.onmessage = (message) => {
        try {
          const event = JSON.parse(String(message.data)) as {
            event?: string;
            data?: Record<string, unknown>;
          };
          if (event.event === 'metrics.updated' && event.data) {
            const sample = event.data as unknown as MetricSample;
            setSummary(
              (current) =>
                current && {
                  ...current,
                  machines_actives: sample.machines_actives,
                  switches_connectes: sample.switches_connectes,
                  regles_actives: sample.regles_actives,
                  debit_total_bps: sample.debit_total_bps,
                },
            );
            setMetricsTick((value) => value + 1);
            setMetricsHistory((current) =>
              [
                ...current.filter((item) => item.collected_at !== sample.collected_at),
                sample,
              ].slice(-240),
            );
          } else if (event.event === 'alert.raised' && event.data) {
            const alert = event.data as unknown as Alert;
            setAlerts((current) =>
              current.some((item) => item.id === alert.id) ? current : [...current, alert],
            );
          } else if (event.event === 'alert.cleared' && event.data) {
            const resolvedId = String(event.data.id ?? '');
            setAlerts((current) => current.filter((item) => item.id !== resolvedId));
          } else if (event.event === 'topology.changed') {
            void api<Topology>('/topology')
              .then(setTopology)
              .catch(() => undefined);
          } else if (event.event === 'reconciliation.updated') {
            void api<{ rapport: ReconciliationReport | null }>('/reconciliation')
              .then((result) => setReconciliation(result.rapport))
              .catch(() => undefined);
          } else if (event.event === 'operation.updated' && user.role !== 'observateur') {
            void api<{ items: Operation[] }>('/operations')
              .then((result) => setOperations(result.items))
              .catch(() => undefined);
          }
        } catch {
          /* Ignore malformed messages from the event stream. */
        }
      };
      socket.onclose = () => {
        setRealtime(false);
        if (!stopped) {
          retryTimer = window.setTimeout(connect, retryDelay);
          retryDelay = Math.min(retryDelay * 2, 30_000);
        }
      };
      socket.onerror = () => socket?.close();
    };
    connect();
    return () => {
      stopped = true;
      window.clearTimeout(retryTimer);
      socket?.close();
      setRealtime(false);
    };
  }, [user]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setShowCommand((value) => !value);
      }
      if (event.key === 'Escape') setShowCommand(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  if (loading)
    return (
      <div className="loading-screen">
        <span className="brand-mark">S</span>
        <div className="skeleton-line" />
      </div>
    );
  if (!user && setup.kind === 'installing') return <InstallingScreen state={setup} />;
  if (!user && setup.kind === 'create')
    return (
      <CreateAdmin<User>
        local={setup.local}
        onDone={(created) => {
          setSetup({ kind: 'ready' });
          setUser(created);
        }}
      />
    );
  if (!user) return <Login onLogin={setUser} />;
  if (user.doit_changer_mot_de_passe) return <ChangePassword user={user} onDone={setUser} />;
  const permitted = navigation.filter((item) => !item.roles || item.roles.includes(user.role));
  const host = topology?.hotes[0];
  const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const matches = permitted.filter((item) => fold(item.label).includes(fold(query.trim())));
  const roleLabel =
    user.role === 'administrateur'
      ? 'Administrateur'
      : user.role === 'operateur'
        ? 'Opérateur'
        : 'Observateur';
  const onCreateMachine = async (input: MachineInput): Promise<void> => {
    await mutate('/topology/machines', input);
  };
  const onMachineState = async (id: string, action: 'start' | 'stop'): Promise<void> => {
    await mutate(`/topology/machines/${id}/${action}`, {});
  };
  const onProbe = async (
    src: string,
    dst: string,
  ): Promise<{ allowed: boolean; reason?: string }> =>
    api(`/connectivity/probe?src=${encodeURIComponent(src)}&dst=${encodeURIComponent(dst)}`);
  const onReconcile = async (): Promise<ReconciliationReport> => {
    const result = await mutate<{ rapport: ReconciliationReport }>('/reconciliation/run', {});
    setReconciliation(result.rapport);
    return result.rapport;
  };
  const onFixDrift = async (cibles?: Array<{ type: string; id: string }>): Promise<void> => {
    await mutate('/reconciliation/fix', cibles ? { cibles } : {});
  };
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand-lockup">
          <span className="brand-mark">S</span>
          <strong>Atelier</strong>
        </div>
        <nav aria-label="Pages">
          {permitted.map((item) => (
            <button
              key={item.page}
              className={`nav-item ${page === item.page ? 'active' : ''}`}
              aria-current={page === item.page ? 'page' : undefined}
              onClick={() => setPage(item.page)}
            >
              <span className="nav-icon">
                <item.icon size={21} strokeWidth={1.9} aria-hidden />
              </span>
              {item.label}
            </button>
          ))}
        </nav>
      </aside>
      <main className="main-area">
        <header className="topbar">
          <span className="host-pill">
            <i className={`led ${host?.etat === 'en_ligne' ? 'led-on' : 'led-error'}`} />
            <b>{host?.nom ?? 'Hôte inconnu'}</b>
            <span>
              {!host
                ? 'Données indisponibles'
                : `${host.mode === 'reel' ? 'Hôte réel' : 'Simulateur'} ${host.etat === 'en_ligne' ? 'en ligne' : 'hors ligne'}`}
            </span>
          </span>
          <div className="topbar-actions">
            <button
              className="search-shortcut"
              onClick={() => {
                setQuery('');
                setShowCommand(true);
              }}
            >
              <Search size={17} aria-hidden /> Aller à… <kbd>Ctrl K</kbd>
            </button>
            <button
              className="icon-button"
              aria-label="Changer de thème"
              onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}
            >
              {theme === 'light' ? <Moon size={18} aria-hidden /> : <Sun size={18} aria-hidden />}
            </button>
            <button className="profile-button" onClick={() => setPage('profile')}>
              <span className="avatar">{user.nom.slice(0, 1)}</span>
              <span>
                <b>{user.nom}</b>
                {user.nom !== roleLabel && <small>{roleLabel}</small>}
              </span>
            </button>
          </div>
        </header>
        <section className="page-content">
          {page === 'resources' ? (
            <ResourcesPage />
          ) : !topology || !summary ? (
            <DataState failed={loadFailed} />
          ) : (
            <PageContent
              userId={user.id}
              metricsTick={metricsTick}
              onTopologyChanged={() =>
                void api<Topology>('/topology')
                  .then(setTopology)
                  .catch(() => undefined)
              }
              page={page}
              topology={topology}
              summary={summary}
              role={user.role}
              name={user.nom}
              operations={operations}
              metricsHistory={metricsHistory}
              alerts={alerts}
              reconciliation={reconciliation}
              realtime={realtime}
              onReconcile={onReconcile}
              onFixDrift={onFixDrift}
              onNavigate={setPage}
              onCreateMachine={onCreateMachine}
              onMachineState={onMachineState}
              onProbe={onProbe}
            />
          )}
        </section>
      </main>
      {showCommand && (
        <div className="command-overlay" role="presentation" onClick={() => setShowCommand(false)}>
          <form
            className="command-box"
            role="dialog"
            aria-modal="true"
            aria-label="Aller à une page"
            onClick={(event) => event.stopPropagation()}
            onSubmit={(event) => {
              event.preventDefault();
              const first = matches[0];
              if (first) {
                setPage(first.page);
                setShowCommand(false);
              }
            }}
          >
            <div className="command-search">
              <Search size={18} aria-hidden />
              <input
                autoFocus
                aria-label="Nom de la page"
                placeholder="Nom de la page…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            {matches.map((item) => (
              <button
                type="button"
                key={item.page}
                onClick={() => {
                  setPage(item.page);
                  setShowCommand(false);
                }}
              >
                <item.icon size={18} aria-hidden />
                {item.label}
              </button>
            ))}
            {matches.length === 0 && <p className="muted">Aucune page de ce nom.</p>}
          </form>
        </div>
      )}
    </div>
  );
}

function Login({ onLogin }: { onLogin: (user: User) => void }): React.JSX.Element {
  const [email, setEmail] = useState('admin@sdn.local');
  const [password, setPassword] = useState('');
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const token = await csrf();
      const response = await fetch('/api/v1/auth/login', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': token },
        body: JSON.stringify({ email, password }),
      });
      if (!response.ok) throw new Error('Adresse ou mot de passe incorrect.');
      const result = (await response.json()) as { user: User };
      onLogin(result.user);
    } catch {
      setError('Adresse ou mot de passe incorrect.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="login-layout">
      <div className="login-art">
        <div className="brand-lockup">
          <span className="brand-mark">S</span>
          <strong>Atelier SDN</strong>
        </div>
        <div className="login-scene" aria-hidden="true">
          <svg viewBox="0 0 520 400">
            <path d="M260 90 L110 280 M260 90 L260 310 M260 90 L415 280" />
          </svg>
          <span className="n1">
            <DeviceIcon kind="switch" size={190} />
          </span>
          <span className="n2">
            <DeviceIcon kind="poste" size={140} />
          </span>
          <span className="n3">
            <DeviceIcon kind="serveur" size={150} />
          </span>
          <span className="n4">
            <DeviceIcon kind="ordinateur" size={150} />
          </span>
        </div>
        <div className="login-message">
          <h1>
            Piloter son réseau,
            <br />
            <em>simplement.</em>
          </h1>
          <p>
            Visualisez votre infrastructure, orchestrez les règles et gardez le contrôle à chaque
            étape.
          </p>
        </div>
        <div className="login-copyright">
          © 2026 Atelier SDN <span>Conçu pour les réseaux qui évoluent.</span>
        </div>
      </div>
      <div className="login-form-area">
        <div className="login-card">
          <div className="login-welcome">
            <h2>Ravi de vous revoir.</h2>
            <p>Connectez-vous pour accéder à votre réseau.</p>
          </div>
          <form onSubmit={(event) => void submit(event)}>
            <label>
              Adresse e-mail
              <input
                type="email"
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </label>
            <label>
              Mot de passe
              <div className="password-input">
                <input
                  type={visible ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
                <button
                  type="button"
                  onClick={() => setVisible(!visible)}
                  aria-label={visible ? 'Masquer' : 'Afficher'}
                >
                  {visible ? 'Masquer' : 'Afficher'}
                </button>
              </div>
            </label>
            {error && (
              <div className="form-error" role="alert">
                {error}
              </div>
            )}
            <button className="primary-button login-submit" disabled={busy}>
              {busy ? (
                <>
                  <span className="button-spinner" /> Connexion…
                </>
              ) : (
                <>
                  Se connecter <span>→</span>
                </>
              )}
            </button>
          </form>
        </div>
        <div className="login-foot">
          Besoin d’aide ? <a href="mailto:admin@sdn.local">Contacter l’administrateur</a>
        </div>
      </div>
    </main>
  );
}

function ChangePassword({
  user,
  onDone,
}: {
  user: User;
  onDone: (user: User) => void;
}): React.JSX.Element {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState('');
  const submit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    try {
      const token = await csrf();
      const result = await api<{ user: User }>('/auth/change-password', {
        method: 'POST',
        headers: { 'x-csrf-token': token },
        body: JSON.stringify({ currentPassword: current, newPassword: next }),
      });
      onDone(result.user);
    } catch {
      setError(
        'Impossible de modifier le mot de passe. Vérifiez le mot de passe actuel et les 12 caractères minimum.',
      );
    }
  };
  return (
    <main className="password-gate">
      <div className="login-card">
        <span className="eyebrow">PREMIÈRE CONNEXION</span>
        <h2>Choisissez un nouveau mot de passe.</h2>
        <p>Votre compte {user.email} utilise un mot de passe temporaire.</p>
        <form onSubmit={(event) => void submit(event)}>
          <label>
            Mot de passe actuel
            <input
              type="password"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
              required
            />
          </label>
          <label>
            Nouveau mot de passe
            <input
              type="password"
              minLength={12}
              value={next}
              onChange={(e) => setNext(e.target.value)}
              required
            />
          </label>
          {error && <div className="form-error">{error}</div>}
          <button className="primary-button">Enregistrer le nouveau mot de passe</button>
        </form>
      </div>
    </main>
  );
}

function DataState({ failed }: { failed: boolean }): React.JSX.Element {
  return failed ? (
    <div className="feature-placeholder" role="alert">
      <span className="placeholder-icon">!</span>
      <h3>Données du réseau indisponibles.</h3>
      <p>
        Le contrôleur ou l’agent d’infrastructure ne répond pas. Aucune donnée n’est inventée : la
        page se mettra à jour dès que le réseau répond.
      </p>
    </div>
  ) : (
    <div className="data-state" role="status">
      <div className="skeleton-line" />
      <span>Chargement des données du réseau…</span>
    </div>
  );
}

function PageContent({
  userId,
  metricsTick,
  page,
  onTopologyChanged,
  topology,
  summary,
  role,
  name,
  operations,
  metricsHistory,
  alerts,
  reconciliation,
  realtime,
  onReconcile,
  onFixDrift,
  onNavigate,
  onCreateMachine,
  onMachineState,
  onProbe,
}: {
  userId: string;
  metricsTick: number;
  onTopologyChanged: () => void;
  page: Page;
  topology: Topology;
  summary: Summary;
  role: User['role'];
  name: string;
  operations: Operation[];
  metricsHistory: MetricSample[];
  alerts: Alert[];
  reconciliation: ReconciliationReport | null;
  realtime: boolean;
  onReconcile: () => Promise<ReconciliationReport>;
  onFixDrift: (cibles?: Array<{ type: string; id: string }>) => Promise<void>;
  onNavigate: (page: Page) => void;
  onCreateMachine: (input: MachineInput) => Promise<void>;
  onMachineState: (id: string, action: 'start' | 'stop') => Promise<void>;
  onProbe: (src: string, dst: string) => Promise<{ allowed: boolean; reason?: string }>;
}): React.JSX.Element {
  if (page === 'dashboard')
    return (
      <Dashboard
        topology={topology}
        summary={summary}
        metrics={metricsHistory}
        operations={operations}
        role={role}
        name={name}
        onNavigate={onNavigate}
      />
    );
  if (page === 'topology')
    return <TopologyPage topology={topology} role={role} onChanged={onTopologyChanged} />;
  if (page === 'machines')
    return (
      <MachinesPage
        topology={topology}
        role={role}
        onCreateMachine={onCreateMachine}
        onMachineState={onMachineState}
        onProbe={onProbe}
      />
    );
  if (page === 'flows')
    return (
      <>
        <PageHeading
          title="Règles de circulation"
          description="Dites qui peut parler à qui, prévisualisez l’impact puis appliquez."
        />
        <FlowsPage machines={topology.machines} switches={topology.switches} role={role} />
      </>
    );
  if (page === 'policies')
    return (
      <>
        <PageHeading
          title="Modèles"
          description="Prévisualisez les effets avant de modifier la circulation réseau."
        />
        <PoliciesPage machines={topology.machines} role={role} />
      </>
    );
  if (page === 'operations')
    return <OperationsPage operations={operations} canOperate={role !== 'observateur'} />;
  if (page === 'monitoring')
    return (
      <MonitoringPage
        tick={metricsTick}
        summary={summary}
        metrics={metricsHistory}
        alerts={alerts}
        reconciliation={reconciliation}
        realtime={realtime}
        canOperate={role !== 'observateur'}
        onReconcile={onReconcile}
        onFixDrift={onFixDrift}
      />
    );
  if (page === 'users') return <UsersPage currentUserId={userId} />;
  if (page === 'audit') return <AuditPage />;
  const labels: Record<Exclude<Page, 'dashboard' | 'topology' | 'machines'>, string> = {
    flows: 'Règles de circulation',
    policies: 'Modèles de politiques',
    operations: 'Opérations',
    monitoring: 'Supervision du réseau',
    users: 'Utilisateurs',
    audit: 'Journal d’audit',
    resources: 'Ressources',
    profile: 'Votre profil',
  };
  const descriptions: Record<Exclude<Page, 'dashboard' | 'topology' | 'machines'>, string> = {
    flows: 'Définissez et prévisualisez les règles OpenFlow de votre réseau.',
    policies: 'Appliquez une politique réseau à partir de modèles prêts à l’emploi.',
    operations: 'Suivez les changements demandés et leur retour arrière.',
    monitoring: 'Surveillez les débits, les équipements et les alertes.',
    users: 'Gérez les comptes et les rôles de la plateforme.',
    audit: 'Consultez les actions et vérifiez l’intégrité du journal.',
    resources: 'Vérifiez et installez les ressources de l’hôte.',
    profile: 'Gérez votre session et vos préférences.',
  };
  const label = labels[page as keyof typeof labels] ?? 'Espace de travail';
  return (
    <>
      <PageHeading title={label} description={descriptions[page as keyof typeof descriptions]} />
      <div className="feature-placeholder">
        <span className="placeholder-icon">✦</span>
        <h3>Votre réseau, prêt à évoluer.</h3>
        <p>
          Cette section est reliée au socle de supervision. Les workflows complets sont en cours
          d’implémentation.
        </p>
        <button className="secondary-button" onClick={() => onNavigate('topology')}>
          Voir la topologie <span>→</span>
        </button>
      </div>
    </>
  );
}

function MonitoringPage({
  tick,
  summary,
  metrics,
  alerts,
  reconciliation,
  realtime,
  canOperate,
  onReconcile,
  onFixDrift,
}: {
  tick: number;
  summary: Summary;
  metrics: MetricSample[];
  alerts: Alert[];
  reconciliation: ReconciliationReport | null;
  realtime: boolean;
  canOperate: boolean;
  onReconcile: () => Promise<ReconciliationReport>;
  onFixDrift: (cibles?: Array<{ type: string; id: string }>) => Promise<void>;
}): React.JSX.Element {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [history, setHistory] = useState<Array<{ id: string; fin: string; total: number }>>([]);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [ports, setPorts] = useState<PortMetric[] | null>(null);
  const [linkMetrics, setLinkMetrics] = useState<LinkMetric[] | null>(null);
  const [portsFailed, setPortsFailed] = useState(false);
  useEffect(() => {
    void Promise.all([
      api<{ items: PortMetric[] }>('/metrics/ports'),
      api<{ items: LinkMetric[] }>('/metrics/links'),
    ])
      .then(([p, l]) => {
        setPorts(p.items);
        setLinkMetrics(l.items);
        setPortsFailed(false);
      })
      .catch(() => setPortsFailed(true));
  }, [tick]);
  const max = Math.max(1, ...metrics.map((item) => item.debit_total_bps));
  const points = metrics
    .map(
      (item, index) =>
        `${metrics.length < 2 ? 50 : (index / (metrics.length - 1)) * 760},${125 - (item.debit_total_bps / max) * 100}`,
    )
    .join(' ');
  const actualDrifts = reconciliation?.ecarts.filter((item) => item.kind !== 'NON_GERE') ?? [];
  const unmanaged = reconciliation?.ecarts.filter((item) => item.kind === 'NON_GERE') ?? [];
  const selectedTargets = [...selected].map((key) => {
    const [type, ...rest] = key.split(':');
    return { type: type ?? '', id: rest.join(':') };
  });
  useEffect(() => {
    void api<{ items: Array<{ id: string; fin: string; total: number }> }>(
      '/reconciliation/history?limit=10',
    )
      .then((result) => setHistory(result.items))
      .catch(() => undefined);
  }, [tick, reconciliation?.id]);
  useEffect(() => {
    setSelected(
      (current) =>
        new Set(
          [...current].filter((key) =>
            actualDrifts.some((item) => `${item.type}:${item.id}` === key),
          ),
        ),
    );
  }, [reconciliation?.id]);
  const canFix = actualDrifts.length > 0 && actualDrifts.every((item) => item.corrigeable);
  const compare = async (): Promise<void> => {
    setBusy(true);
    setFeedback('');
    try {
      const result = await onReconcile();
      setFeedback(`Comparaison terminée · ${result.total} écart(s).`);
    } catch {
      setFeedback('La comparaison a échoué. Vérifiez la disponibilité des adaptateurs.');
    } finally {
      setBusy(false);
    }
  };
  const fix = async (cibles?: Array<{ type: string; id: string }>): Promise<void> => {
    setBusy(true);
    setFeedback('');
    try {
      await onFixDrift(cibles);
      setSelected(new Set());
      setFeedback('Correction mise en file. La page se mettra à jour à la fin de l’opération.');
    } catch {
      setFeedback('Impossible de mettre la correction en file.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PageHeading
        title="Supervision"
        description="Suivez le trafic mesuré, les équipements connectés et les alertes actives."
        action={
          <div className="heading-actions">
            <span className={`realtime-badge ${realtime ? 'connected' : ''}`}>
              <i />
              {realtime ? 'Temps réel actif' : 'Reconnexion…'}
            </span>
            {canOperate && (
              <button className="secondary-button" onClick={() => void compare()} disabled={busy}>
                {busy ? 'Comparaison…' : 'Comparer maintenant'}
              </button>
            )}
          </div>
        }
      />
      <section className="monitoring-stat-grid">
        <article className="panel monitoring-stat">
          <span className="stat-label">Trafic mesuré</span>
          <strong>
            {(summary.debit_total_bps / 1_000_000).toFixed(2)} <small>Mbps</small>
          </strong>
          <span>Somme des débits entrants et sortants</span>
        </article>
        <article className="panel monitoring-stat">
          <span className="stat-label">Switchs connectés</span>
          <strong>{summary.switches_connectes}</strong>
          <span>Connexions OpenFlow actives</span>
        </article>
        <article className="panel monitoring-stat">
          <span className="stat-label">Machines actives</span>
          <strong>{summary.machines_actives}</strong>
          <span>Machines en état démarré</span>
        </article>
        <article className="panel monitoring-stat">
          <span className="stat-label">Règles actives</span>
          <strong>{summary.regles_actives}</strong>
          <span>Règles présentes dans l’état voulu</span>
        </article>
      </section>
      <section className="monitoring-layout">
        <article className="panel monitoring-chart-panel">
          <div className="panel-heading">
            <div>
              <h2>Évolution sur 60 minutes</h2>
            </div>
            <span className="sample-count">{metrics.length} mesures</span>
          </div>
          {metrics.length > 1 ? (
            <svg
              className="monitoring-chart"
              viewBox="0 0 760 140"
              role="img"
              aria-label="Historique du débit réseau"
            >
              <defs>
                <linearGradient id="metric-fill" x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0" stopColor="#e9a90c" stopOpacity=".28" />
                  <stop offset="1" stopColor="#e9a90c" stopOpacity="0" />
                </linearGradient>
              </defs>
              <polyline points={`0,125 ${points} 760,125`} fill="url(#metric-fill)" stroke="none" />
              <polyline
                points={points}
                fill="none"
                stroke="#e9a90c"
                strokeWidth="3"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            </svg>
          ) : (
            <div className="monitoring-empty">
              Les mesures apparaîtront après les premières collectes.
            </div>
          )}
          <div className="chart-axis">
            <span>−60 min</span>
            <span>−30 min</span>
            <span>Maintenant</span>
          </div>
        </article>
        <article className="panel alerts-panel">
          <div className="panel-heading">
            <div>
              <h2>Alertes ouvertes</h2>
            </div>
            <span className="alert-count">{alerts.length}</span>
          </div>
          {alerts.length ? (
            <ul className="alert-list">
              {alerts.map((alert) => (
                <li key={alert.id} className={alert.gravite}>
                  <span className="alert-marker">!</span>
                  <span>
                    <strong>
                      {alert.code === 'SWITCH_DISCONNECTED'
                        ? 'Switch déconnecté'
                        : alert.code === 'VM_CRASHED'
                          ? 'Machine arrêtée'
                          : alert.code === 'DRIFT_DETECTED'
                            ? 'Dérive détectée'
                            : 'Lien indisponible'}
                    </strong>
                    <small>{alert.message}</small>
                    <small>{new Date(alert.ouverte_le).toLocaleTimeString('fr-FR')}</small>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <div className="monitoring-empty alerts-empty">
              <span>✓</span>
              <strong>Aucune alerte active</strong>
              <small>Les alertes réseau se fermeront après rétablissement.</small>
            </div>
          )}
        </article>
      </section>
      <section className="panel reconcile-panel">
        <div className="panel-heading">
          <div>
            <h2>Réconciliation</h2>
          </div>
          <span className={`reconcile-state ${reconciliation?.total ? 'has-drift' : ''}`}>
            {reconciliation ? `${reconciliation.total} écart(s)` : 'Aucune comparaison'}
          </span>
        </div>
        {!reconciliation ? (
          <p className="monitoring-empty reconcile-empty">
            Lancez une comparaison pour vérifier l’état réel du réseau.
          </p>
        ) : reconciliation.total === 0 ? (
          <p className="reconcile-clean">
            <i className="status-dot" />
            Aucun écart détecté · dernière comparaison{' '}
            {new Date(reconciliation.fin).toLocaleTimeString('fr-FR')}
          </p>
        ) : (
          <>
            <ul className="drift-list">
              {actualDrifts.map((item) => {
                const key = `${item.type}:${item.id}`;
                return (
                  <li key={key}>
                    {canOperate && (
                      <input
                        type="checkbox"
                        aria-label={`Corriger ${key}`}
                        disabled={!item.corrigeable}
                        checked={selected.has(key)}
                        onChange={(event) =>
                          setSelected((current) => {
                            const next = new Set(current);
                            if (event.target.checked) next.add(key);
                            else next.delete(key);
                            return next;
                          })
                        }
                      />
                    )}
                    <span className="drift-kind">{item.kind}</span>
                    <span>
                      <strong>
                        {driftType[item.type]} · {item.id.slice(0, 12)}
                      </strong>
                      <small>{item.details}</small>
                    </span>
                    <small>{item.corrigeable ? 'Corrigeable' : 'Correction indisponible'}</small>
                  </li>
                );
              })}
            </ul>
            {canOperate && (
              <div className="reconcile-actions">
                {canFix && (
                  <button className="primary-button" onClick={() => void fix()} disabled={busy}>
                    Corriger tous les écarts
                  </button>
                )}
                <button
                  className="secondary-button"
                  onClick={() => void fix(selectedTargets)}
                  disabled={busy || selected.size === 0}
                >
                  Corriger la sélection ({selected.size})
                </button>
                {!canFix && (
                  <small>
                    Certains écarts demandent une intervention hors plateforme (lien physiquement en
                    panne, pont déconnecté).
                  </small>
                )}
              </div>
            )}
          </>
        )}
        {unmanaged.length > 0 && (
          <details className="drift-unmanaged">
            <summary>{unmanaged.length} élément(s) non géré(s) observé(s), jamais modifiés</summary>
            <ul>
              {unmanaged.map((item) => (
                <li key={`${item.type}:${item.id}`}>{item.details}</li>
              ))}
            </ul>
          </details>
        )}
        {history.length > 0 && (
          <details className="drift-history">
            <summary>Historique des comparaisons ({history.length})</summary>
            <ol>
              {history.slice(0, 10).map((entry) => (
                <li key={entry.id}>
                  {new Date(entry.fin).toLocaleString('fr-FR')} —{' '}
                  {entry.total === 0 ? 'aucun écart' : `${entry.total} écart(s)`}
                </li>
              ))}
            </ol>
          </details>
        )}
        {feedback && (
          <p className="form-feedback" role="status">
            {feedback}
          </p>
        )}
      </section>
      <TrafficTables ports={ports} links={linkMetrics} failed={portsFailed} />
      <div className="monitoring-footnote">
        <span>
          <i className={realtime ? 'status-dot' : 'vm-status-dot'} />
          Collecte toutes les 15 secondes
        </span>
        <span>Rétention des mesures · 24 heures</span>
      </div>
    </>
  );
}

const driftType: Record<string, string> = {
  switch: 'Switch',
  machine: 'Machine',
  link: 'Lien',
  flow: 'Règle',
};
const formatRate = (bps: number | null | undefined): string =>
  bps === null || bps === undefined
    ? '—'
    : bps >= 1_000_000
      ? `${(bps / 1_000_000).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} Mbit/s`
      : `${(bps / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} kbit/s`;
function TrafficTables({
  ports,
  links,
  failed,
}: {
  ports: PortMetric[] | null;
  links: LinkMetric[] | null;
  failed: boolean;
}): React.JSX.Element {
  if (failed)
    return (
      <p role="alert" className="monitoring-empty">
        Les débits par port et par lien sont indisponibles : l’adaptateur ne répond pas.
      </p>
    );
  if (!ports || !links)
    return (
      <p role="status" className="monitoring-empty">
        Chargement des débits par port et par lien…
      </p>
    );
  return (
    <section className="monitoring-traffic">
      <article className="panel table-panel">
        <div className="panel-heading">
          <div>
            <h2>Liens inter-switchs</h2>
          </div>
        </div>
        <table aria-label="Débit par lien">
          <thead>
            <tr>
              <th>Lien</th>
              <th>A → B</th>
              <th>B → A</th>
              <th>Total</th>
            </tr>
          </thead>
          <tbody>
            {links.map((link) => (
              <tr key={link.id}>
                <td>
                  {link.a} ↔ {link.b}
                </td>
                <td>{formatRate(link.a_vers_b_bps)}</td>
                <td>{formatRate(link.b_vers_a_bps)}</td>
                <td>
                  <strong>{link.mesure ? formatRate(link.total_bps) : 'Pas encore mesuré'}</strong>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {links.length === 0 && <p className="monitoring-empty">Aucun lien entre switchs.</p>}
      </article>
      <article className="panel table-panel">
        <div className="panel-heading">
          <div>
            <h2>Ports des switchs</h2>
          </div>
          <span className="sample-count">{ports.length} ports</span>
        </div>
        <table aria-label="Débit par port">
          <thead>
            <tr>
              <th>Switch</th>
              <th>Port</th>
              <th>Rattaché à</th>
              <th>Réception</th>
              <th>Émission</th>
              <th>Erreurs</th>
            </tr>
          </thead>
          <tbody>
            {ports.map((port) => (
              <tr key={`${port.dpid}:${port.port_no}`}>
                <td>{port.switch_nom}</td>
                <td>{port.port_nom}</td>
                <td>
                  {port.cible
                    ? `${port.cible.type === 'machine' ? 'Machine' : 'Lien'} ${port.cible.nom}`
                    : '—'}
                </td>
                <td>{formatRate(port.rx_bps)}</td>
                <td>{formatRate(port.tx_bps)}</td>
                <td>{port.rx_errors + port.tx_errors}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {ports.length === 0 && (
          <p className="monitoring-empty">Aucune mesure de port pour le moment.</p>
        )}
      </article>
    </section>
  );
}
function PageHeading({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="page-heading">
      <div>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {action}
    </div>
  );
}
function TopologyPage({
  topology,
  role,
  onChanged,
}: {
  topology: Topology;
  role: User['role'];
  onChanged: () => void;
}): React.JSX.Element {
  return (
    <>
      <PageHeading
        title="Topologie"
        description={
          role === 'observateur'
            ? 'Le plan de votre réseau, en direct.'
            : 'Glissez un équipement sur la carte, reliez-le, cliquez dessus pour le régler.'
        }
      />
      <TopologyEditor
        topology={topology as unknown as EditorTopology}
        role={role}
        onChanged={onChanged}
      />
    </>
  );
}
function MachinesPage({
  topology,
  role,
  onCreateMachine,
  onMachineState,
  onProbe,
}: {
  topology: Topology;
  role: User['role'];
  onCreateMachine: (input: MachineInput) => Promise<void>;
  onMachineState: (id: string, action: 'start' | 'stop') => Promise<void>;
  onProbe: (src: string, dst: string) => Promise<{ allowed: boolean; reason?: string }>;
}): React.JSX.Element {
  const [feedback, setFeedback] = useState('');
  const [filter, setFilter] = useState('');
  const visible = topology.machines.filter((vm) =>
    `${vm.nom} ${vm.ip ?? ''}`.includes(filter.trim().toLowerCase()),
  );
  const run = async (task: () => Promise<void>): Promise<void> => {
    try {
      await task();
      setFeedback('Opération envoyée. Son état apparaît dans Opérations.');
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'La requête a échoué.');
    }
  };
  return (
    <>
      <PageHeading
        title="Machines"
        description="Les machines virtuelles de votre infrastructure."
        action={
          role === 'observateur' ? undefined : (
            <button
              className="primary-button"
              onClick={() =>
                document.getElementById('machine-creation')?.scrollIntoView({ behavior: 'smooth' })
              }
            >
              ＋ Nouvelle machine
            </button>
          )
        }
      />
      <div className="panel table-panel">
        <div className="table-toolbar">
          <div className="search-field">
            <Search size={17} aria-hidden />
            <input
              aria-label="Rechercher une machine"
              placeholder="Nom ou adresse IP…"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
          </div>
          <span>{feedback}</span>
        </div>
        <table>
          <thead>
            <tr>
              <th>Nom</th>
              <th>État</th>
              <th>Switch</th>
              <th>Adresse IP</th>
              <th>Ressources</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((vm) => (
              <tr key={vm.id}>
                <td>
                  <span className="table-machine">
                    <DeviceIcon
                      kind={machineModel(vm.vcpu, vm.memoire_mo)}
                      state={vm.etat === 'demarree' ? 'on' : 'off'}
                      size={42}
                    />
                    <span>
                      <strong>{vm.nom}</strong>
                      <small>{vm.mac}</small>
                    </span>
                  </span>
                </td>
                <td>
                  <span className="status-pill">
                    <i className={vm.etat === 'demarree' ? 'status-dot' : 'vm-status-dot'} />
                    {vm.etat === 'demarree' ? 'Démarrée' : 'Arrêtée'}
                  </span>
                </td>
                <td>
                  <span className="mono">
                    {topology.switches.find((sw) => sw.id === vm.switch_id)?.nom ?? '—'}
                  </span>
                </td>
                <td className="mono">{vm.ip ?? '—'}</td>
                <td>
                  {vm.vcpu} vCPU,{' '}
                  {(vm.memoire_mo / 1024).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Go
                </td>
                <td>
                  {role === 'observateur' ? (
                    'Lecture seule'
                  ) : (
                    <div className="row-actions">
                      <button
                        className="secondary-button"
                        onClick={() =>
                          void run(() =>
                            onMachineState(vm.id, vm.etat === 'demarree' ? 'stop' : 'start'),
                          )
                        }
                      >
                        {vm.etat === 'demarree' ? 'Arrêter' : 'Démarrer'}
                      </button>
                      <button
                        className="secondary-button"
                        onClick={() =>
                          void (async () => {
                            const result = await onProbe(
                              vm.id,
                              topology.machines.find((item) => item.id !== vm.id)?.id ?? vm.id,
                            );
                            setFeedback(
                              result.allowed
                                ? 'Test : connectivité autorisée.'
                                : `Test : bloqué (${result.reason ?? 'inconnu'}).`,
                            );
                          })()
                        }
                      >
                        Tester
                      </button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="table-footer">
          {visible.length} machine(s) sur {topology.machines.length}
        </div>
      </div>
      {role !== 'observateur' && <MachineCreation topology={topology} onCreate={onCreateMachine} />}
    </>
  );
}

function MachineCreation({
  topology,
  onCreate,
}: {
  topology: Topology;
  onCreate: (input: MachineInput) => Promise<void>;
}): React.JSX.Element {
  const [name, setName] = useState('vm7');
  const [switchId, setSwitchId] = useState(topology.switches[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const submit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      await onCreate({
        hote_id: topology.hotes[0]?.id ?? '',
        switch_id: switchId,
        nom: name,
        vcpu: 2,
        memoire_mo: 2048,
        disque_go: 20,
        image: 'debian-12',
      });
      setMessage(`${name} est en cours de création. Suivez son opération dans la page Opérations.`);
      setName('');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'La création a échoué.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="panel table-panel" id="machine-creation">
      <div className="panel-heading">
        <div>
          <h2>Ajouter au réseau</h2>
        </div>
      </div>
      <form className="machine-create-form" onSubmit={(event) => void submit(event)}>
        <label>
          Nom
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            pattern="[a-z][a-z0-9_-]{1,30}"
            minLength={2}
            maxLength={31}
            required
          />
        </label>
        <label>
          Switch
          <select value={switchId} onChange={(event) => setSwitchId(event.target.value)} required>
            {topology.switches.map((sw) => (
              <option value={sw.id} key={sw.id}>
                {sw.nom}
              </option>
            ))}
          </select>
        </label>
        <button className="primary-button" disabled={busy || topology.switches.length === 0}>
          {busy ? 'Création…' : 'Créer la machine'}
        </button>
      </form>
      {message && (
        <p className="form-feedback" role="status">
          {message}
        </p>
      )}
    </section>
  );
}

export { App };
