import { useCallback, useEffect, useState } from 'react';
import './resources.css';
import { api, send } from './http';

type State = 'ok' | 'absent' | 'bloque' | 'indisponible';
type Resource = {
  id: string;
  nom: string;
  categorie: 'materiel' | 'logiciel' | 'service' | 'image';
  description: string;
  requis: boolean;
  depend: string[];
  etat: State;
  details: Array<{ verification: string; ok: boolean; message: string }>;
  manuel: string | null;
  installable: boolean;
  redemarrable: boolean;
};
type Step = {
  id: string;
  nom: string;
  statut: 'en_attente' | 'en_cours' | 'succes' | 'echec' | 'bloque' | 'deja_ok';
  message: string | null;
};
type Task = {
  id: string;
  type: string;
  statut: 'en_cours' | 'succes' | 'partiel' | 'echec';
  etapes: Step[];
  journal: string[];
};
type Reply = {
  mode: 'simulated' | 'local' | 'remote';
  pret: boolean;
  items: Resource[];
  tache: Task | null;
};

const stateLabel: Record<State, string> = {
  ok: 'En place',
  absent: 'À installer',
  bloque: 'Action nécessaire',
  indisponible: 'Vérification impossible',
};
const stepLabel: Record<Step['statut'], string> = {
  en_attente: 'En attente',
  en_cours: 'En cours…',
  succes: 'Terminé',
  echec: 'Échec',
  bloque: 'Bloqué',
  deja_ok: 'Déjà en place',
};
const taskLabel: Record<Task['statut'], string> = {
  en_cours: 'En cours',
  succes: 'Terminé',
  partiel: 'Terminé en partie',
  echec: 'Échec',
};
const categories: Array<[Resource['categorie'], string]> = [
  ['materiel', 'Matériel'],
  ['logiciel', 'Logiciels'],
  ['service', 'Services SDN'],
  ['image', 'Images de machines'],
];

export function ResourcesPage(): React.JSX.Element {
  const [data, setData] = useState<Reply | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(async (): Promise<void> => {
    try {
      setData(await api<Reply>('/resources'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'État des ressources indisponible.');
    }
  }, []);
  const active = data?.tache?.statut === 'en_cours';
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), active ? 1500 : 15_000);
    return () => window.clearInterval(timer);
  }, [refresh, active]);
  const run = async (path: string, body?: unknown): Promise<void> => {
    setBusy(true);
    setError('');
    try {
      await send('POST', path, body ?? {});
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Action impossible.');
    } finally {
      setBusy(false);
    }
  };
  const names = new Map(data?.items.map((item) => [item.id, item.nom]));
  const missing = data?.items.filter((item) => item.requis && item.etat === 'absent') ?? [];
  const blocked =
    data?.items.filter(
      (item) => item.requis && (item.etat === 'bloque' || item.etat === 'indisponible'),
    ) ?? [];
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Ressources</h1>
          <p>
            Tout ce dont le réseau a besoin sur l’hôte : vérifié, téléchargé, configuré et démarré
            d’ici.
          </p>
        </div>
      </div>
      {error && (
        <p role="alert" className="flows-message error">
          {error}
        </p>
      )}
      {!data ? (
        <p role="status">Vérification de l’hôte…</p>
      ) : (
        <>
          {data.mode === 'simulated' && (
            <p className="flows-message" role="note">
              Mode simulé : ces actions n’ont aucun effet sur la machine.
            </p>
          )}
          <section className="panel resources-summary" aria-labelledby="resources-summary-title">
            <div>
              <h2 id="resources-summary-title">
                {data.pret
                  ? 'L’hôte est prêt.'
                  : active
                    ? 'Mise en place en cours…'
                    : missing.length
                      ? `${missing.length} ressource(s) à installer`
                      : 'Une action de votre part est nécessaire'}
              </h2>
              <p>
                {data.pret
                  ? 'Toutes les ressources requises sont en place.'
                  : blocked.length
                    ? `À régler sur l’hôte : ${blocked.map((item) => item.nom).join(', ')}.`
                    : 'La plateforme s’occupe des téléchargements, de l’ordre et de la configuration.'}
              </p>
            </div>
            {!data.pret && missing.length > 0 && (
              <button
                className="primary-button"
                disabled={busy || active}
                onClick={() => void run('/resources/install')}
              >
                Tout installer et configurer
              </button>
            )}
          </section>
          {data.tache && (
            <section className="panel resources-task" aria-labelledby="resources-task-title">
              <h2 id="resources-task-title">
                Dernière action : <span aria-live="polite">{taskLabel[data.tache.statut]}</span>
              </h2>
              <ol>
                {data.tache.etapes.map((step) => (
                  <li key={step.id}>
                    <span className={`resource-state ${step.statut}`}>
                      {stepLabel[step.statut]}
                    </span>
                    <span>
                      <b>{step.nom}</b>
                      {step.message && <small>{step.message}</small>}
                    </span>
                  </li>
                ))}
              </ol>
              {data.tache.journal.length > 0 && (
                <details>
                  <summary>Journal détaillé</summary>
                  <pre tabIndex={0} aria-label="Journal détaillé">
                    {data.tache.journal.join('\n')}
                  </pre>
                </details>
              )}
            </section>
          )}
          {categories.map(([key, label]) => (
            <section className="panel resources-group" key={key} aria-labelledby={`group-${key}`}>
              <h2 id={`group-${key}`}>{label}</h2>
              <ul>
                {data.items
                  .filter((item) => item.categorie === key)
                  .map((item) => (
                    <li key={item.id}>
                      <span className={`resource-state ${item.etat}`}>{stateLabel[item.etat]}</span>
                      <div>
                        <b>{item.nom}</b>
                        {!item.requis && <small>Facultatif</small>}
                        <p>{item.description}</p>
                        {item.depend.length > 0 && (
                          <small>
                            Dépend de : {item.depend.map((id) => names.get(id) ?? id).join(', ')}
                          </small>
                        )}
                        {item.manuel && <p className="resource-manual">{item.manuel}</p>}
                        {item.etat !== 'ok' && (
                          <small>
                            {item.details
                              .filter((detail) => !detail.ok)
                              .map((detail) => `${detail.verification} : ${detail.message}`)
                              .join(' · ')}
                          </small>
                        )}
                      </div>
                      <div className="resource-actions">
                        {item.etat === 'absent' && (
                          <button
                            className="secondary-button"
                            disabled={busy || active}
                            aria-label={`Installer ${item.nom}`}
                            onClick={() => void run('/resources/install', { ids: [item.id] })}
                          >
                            Installer
                          </button>
                        )}
                        {item.etat === 'ok' && item.redemarrable && (
                          <button
                            className="secondary-button"
                            disabled={busy || active}
                            aria-label={`Redémarrer ${item.nom}`}
                            onClick={() => void run(`/resources/${item.id}/restart`)}
                          >
                            Redémarrer
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
              </ul>
            </section>
          ))}
        </>
      )}
    </>
  );
}
