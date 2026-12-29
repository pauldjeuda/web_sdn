import { ArrowUpRight, Bell, Check } from 'lucide-react';
import { DeviceIcon } from './DeviceIcon';
import { operationName } from './operation-labels';

type Topology = {
  hotes: Array<{ nom: string; mode?: string }>;
  switches: Array<{
    id: string;
    nom: string;
    etat: string;
    nombre_regles: number;
    statut_sync?: string;
  }>;
  machines: Array<{
    id: string;
    nom: string;
    switch_id?: string;
    etat: string;
    statut_sync?: string;
  }>;
};
type Summary = {
  machines_actives: number;
  switches_connectes: number;
  regles_actives: number;
  alertes_ouvertes: number;
  debit_total_bps: number;
  tendances?: { machines: number | null; debit: number | null };
};
type Sample = { debit_total_bps: number; collected_at: string };
type Operation = { id: string; type: string; statut: string; cree_le: string };
type Target = 'topology' | 'monitoring' | 'operations';

const isOn = (m: { etat: string; statut_sync?: string }): boolean =>
  m.etat === 'demarree' && m.statut_sync !== 'ecart';
const mbps = (bps: number): string =>
  (bps / 1_000_000).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const trendText = (value: number | null | undefined): string =>
  value === null || value === undefined
    ? 'Pas assez de mesures pour comparer'
    : value === 0
      ? 'Stable sur l’heure'
      : `${value > 0 ? '+' : '−'}${Math.abs(value).toLocaleString('fr-FR')} % sur l’heure`;
const operationState = (statut: string): 'ok' | 'erreur' | 'cours' =>
  statut === 'appliquee'
    ? 'ok'
    : ['refusee', 'echec', 'annulee'].includes(statut)
      ? 'erreur'
      : 'cours';
const operationLabel: Record<string, string> = {
  appliquee: 'Fait',
  refusee: 'Refusée',
  echec: 'Échec',
  annulee: 'Annulée',
};

export function Dashboard({
  topology,
  summary,
  metrics,
  operations,
  role,
  name,
  onNavigate,
}: {
  topology: Topology;
  summary: Summary;
  metrics: Sample[];
  operations: Operation[];
  role: string;
  name: string;
  onNavigate: (page: Target) => void;
}): React.JSX.Element {
  const total = topology.machines.length;
  const started = summary.machines_actives;
  const share = total ? Math.min(1, started / total) : 0;
  const peak = Math.max(summary.debit_total_bps, ...metrics.map((m) => m.debit_total_bps));
  const level = peak ? summary.debit_total_bps / peak : 0;
  const arc = 251.3; // longueur de l'arc de 240° (rayon 60)
  return (
    <>
      <div className="welcome-row">
        <div>
          <h1>Bonjour, {name.split(' ')[0]} !</h1>
          <p>
            Voici votre réseau en ce moment
            {topology.hotes[0]?.mode === 'reel' ? '.' : ' (mode simulé).'}
          </p>
        </div>
        <button className="primary-button" onClick={() => onNavigate('topology')}>
          Construire le réseau <ArrowUpRight size={18} aria-hidden />
        </button>
      </div>
      <div className="home-grid">
        <section className="tile hero-tile" aria-label="Activité du réseau">
          <div className="hero-text">
            <h2>Activité du réseau</h2>
            <ul className="hero-legend">
              <li>
                <i className="swatch yellow" /> Machines démarrées,{' '}
                <span>sur {total} machine(s)</span>
              </li>
              <li>
                <i className="swatch coral" /> Règles actives
              </li>
              <li>
                <i className="swatch ink" /> Switchs connectés, sur {topology.switches.length}
              </li>
            </ul>
          </div>
          <div className="bubbles">
            <div className="bubble yellow">
              <b>{started}</b>
              <span>machines</span>
            </div>
            <div className="bubble coral">
              <b>{summary.regles_actives}</b>
              <span>règles</span>
            </div>
            <div className="bubble ink">
              <b>{summary.switches_connectes}</b>
              <span>switchs</span>
            </div>
          </div>
          <button
            className={`alert-pill ${summary.alertes_ouvertes ? 'has-alerts' : ''}`}
            onClick={() => onNavigate('monitoring')}
          >
            {summary.alertes_ouvertes ? (
              <>
                <Bell size={17} aria-hidden /> {summary.alertes_ouvertes} alerte(s) à examiner
              </>
            ) : (
              <>
                <Check size={17} aria-hidden /> Aucune alerte
              </>
            )}
          </button>
        </section>
        <section className="tile dark-tile">
          <div className="tile-head">
            <h2>Vos équipements</h2>
            <button className="text-button" onClick={() => onNavigate('topology')}>
              Ouvrir la carte
            </button>
          </div>
          <ul className="dots">
            {[
              ...topology.switches.map((s) => ({ ...s, on: s.etat === 'actif' })),
              ...topology.machines.map((m) => ({ ...m, on: m.etat === 'demarree' })),
            ]
              .slice(0, 28)
              .map((item) => (
                <li
                  key={item.id}
                  className={item.statut_sync === 'ecart' ? 'drift' : item.on ? 'on' : 'off'}
                  title={`${item.nom} : ${item.statut_sync === 'ecart' ? 'écart à corriger' : item.on ? 'en service' : 'à l’arrêt'}`}
                >
                  <span>{item.nom}</span>
                </li>
              ))}
          </ul>
          <ul className="dots-legend">
            <li>
              <i className="on" /> En service
            </li>
            <li>
              <i className="off" /> À l’arrêt
            </li>
            <li>
              <i className="drift" /> Écart
            </li>
          </ul>
        </section>
        <div className="home-stack">
          <section className="tile gauge-tile">
            <div>
              <h2>Débit</h2>
              <p>{trendText(summary.tendances?.debit)}</p>
              <button className="text-button" onClick={() => onNavigate('monitoring')}>
                Voir la supervision
              </button>
            </div>
            <svg
              viewBox="0 0 150 128"
              role="img"
              aria-label={`Débit actuel ${mbps(summary.debit_total_bps)} Mbit/s, pic de l’heure ${mbps(peak)} Mbit/s`}
            >
              <path d="M 23 105 A 60 60 0 1 1 127 105" className="gauge-track" />
              <path
                d="M 23 105 A 60 60 0 1 1 127 105"
                className="gauge-value"
                strokeDasharray={`${arc * level} 400`}
              />
              <text x="75" y="76" className="gauge-number">
                {mbps(summary.debit_total_bps)}
              </text>
              <text x="75" y="95" className="gauge-unit">
                Mbit/s
              </text>
              <text x="75" y="122" className="gauge-unit">
                pic {mbps(peak)}
              </text>
            </svg>
          </section>
          <section className="tile">
            <div className="tile-head">
              <h2>Machines démarrées</h2>
              <span>
                <b className="share">{Math.round(share * 100)} %</b>
              </span>
            </div>
            <div
              className="slider"
              role="img"
              aria-label={`${started} machines démarrées sur ${total}`}
            >
              <i style={{ width: `${share * 100}%` }} />
              <span style={{ left: `clamp(24px, ${share * 100}%, calc(100% - 24px))` }}>
                {started}
              </span>
            </div>
            <div className="slider-ends">
              <span>0</span>
              <span>{total}</span>
            </div>
          </section>
        </div>
        <section className="tile switches-tile">
          <div className="tile-head">
            <h2>Vos switchs</h2>
            <button className="add-button" onClick={() => onNavigate('topology')}>
              Ajouter <i aria-hidden="true">+</i>
            </button>
          </div>
          {topology.switches.length === 0 && (
            <p className="muted">Aucun switch. Ajoutez-en un depuis la carte.</p>
          )}
          <ul className="rows">
            {topology.switches.slice(0, 5).map((s) => {
              const machines = topology.machines.filter((m) => m.switch_id === s.id);
              const on = machines.filter(isOn).length;
              return (
                <li key={s.id}>
                  <DeviceIcon kind="switch" state={s.etat === 'actif' ? 'on' : 'error'} size={46} />
                  <div>
                    <b>{s.nom}</b>
                    <small>
                      {s.etat === 'actif' ? 'Connecté' : 'Déconnecté'}, {s.nombre_regles} règle(s)
                    </small>
                  </div>
                  <span className="row-count">
                    Machines{' '}
                    <b>
                      {on}/{machines.length}
                    </b>
                  </span>
                  <span className="ticks" aria-hidden="true">
                    {machines.slice(0, 12).map((m) => (
                      <i key={m.id} className={isOn(m) ? 'on' : ''} />
                    ))}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
        <section className="tile traffic-tile">
          <div className="tile-head">
            <h2>Trafic de la dernière heure</h2>
            <span className="muted">{metrics.length} mesures</span>
          </div>
          <TrafficChart samples={metrics} />
        </section>
        <section className="tile">
          <div className="tile-head">
            <h2>Dernières opérations</h2>
            {role !== 'observateur' && (
              <button className="text-button" onClick={() => onNavigate('operations')}>
                Tout voir
              </button>
            )}
          </div>
          {role === 'observateur' ? (
            <p className="muted">Réservé aux opérateurs.</p>
          ) : operations.length === 0 ? (
            <p className="muted">Aucune opération pour le moment.</p>
          ) : (
            <ul className="op-list">
              {operations.slice(0, 5).map((o) => {
                const state = operationState(o.statut);
                return (
                  <li key={o.id}>
                    <b>{operationName(o.type)}</b>
                    <small>
                      {new Date(o.cree_le).toLocaleTimeString('fr-FR', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </small>
                    <span className={`op-state ${state}`}>
                      {operationLabel[o.statut] ?? 'En cours'}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}
function TrafficChart({ samples }: { samples: Sample[] }): React.JSX.Element {
  if (samples.length < 2)
    return (
      <p className="muted">Le graphique se remplit à mesure que les compteurs sont relevés.</p>
    );
  const values = samples.map((s) => s.debit_total_bps / 1_000_000);
  const ceiling = Math.max(0.05, ...values);
  const points = values
    .map(
      (value, index) =>
        `${(index * (680 / (values.length - 1))).toFixed(1)},${(154 - (value / ceiling) * 142).toFixed(1)}`,
    )
    .join(' ');
  const time = (index: number): string =>
    new Date(samples[index]?.collected_at ?? Date.now()).toLocaleTimeString('fr-FR', {
      hour: '2-digit',
      minute: '2-digit',
    });
  return (
    <div className="traffic">
      <div className="traffic-scale">
        <span>{ceiling.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Mbit/s</span>
        <span>0</span>
      </div>
      <svg
        viewBox="0 0 680 160"
        preserveAspectRatio="none"
        role="img"
        aria-label="Débit réseau mesuré sur les 60 dernières minutes"
      >
        <defs>
          <linearGradient id="trafficFill" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="#ffd23a" stopOpacity=".7" />
            <stop offset="1" stopColor="#ffd23a" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={`M ${points} L 680,160 L 0,160 Z`} fill="url(#trafficFill)" />
        <polyline
          points={points}
          fill="none"
          className="traffic-line"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <div className="traffic-times">
        <span>{time(0)}</span>
        <span>{time(Math.floor(samples.length / 2))}</span>
        <span>{time(samples.length - 1)}</span>
      </div>
    </div>
  );
}
