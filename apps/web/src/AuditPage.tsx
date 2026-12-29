import { useEffect, useState } from 'react';
import './flows.css';
import { api, csrf } from './http';

type Entry = {
  id: number;
  horodatage: string;
  auteur_email: string;
  action: string;
  cible_type: string;
  cible_id: string;
  resultat: string;
  hash: string;
};
type Page = { items: Entry[]; total: number; prochain_id: number | null };
type Filters = {
  auteur: string;
  action: string;
  resultat: string;
  cible_type: string;
  depuis: string;
  jusqua: string;
};
const empty: Filters = {
  auteur: '',
  action: '',
  resultat: '',
  cible_type: '',
  depuis: '',
  jusqua: '',
};
const query = (filters: Filters, extra: Record<string, string> = {}): string => {
  const params = new URLSearchParams(extra);
  for (const [key, value] of Object.entries(filters))
    if (value)
      params.set(key, key === 'depuis' || key === 'jusqua' ? new Date(value).toISOString() : value);
  return params.toString();
};
const resultLabel: Record<string, string> = { succes: 'Succès', echec: 'Échec', refus: 'Refus' };

export function AuditPage(): React.JSX.Element {
  const [filters, setFilters] = useState<Filters>(empty);
  const [applied, setApplied] = useState<Filters>(empty);
  const [items, setItems] = useState<Entry[] | null>(null);
  const [total, setTotal] = useState(0);
  const [next, setNext] = useState<number | null>(null);
  const [integrity, setIntegrity] = useState<{
    valide: boolean;
    total: number;
    invalide_a?: number;
  } | null>(null);
  const [info, setInfo] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = (current: Filters, cursor?: number): void => {
    void api<Page>(
      `/audit?${query(current, { limit: '50', ...(cursor ? { avant_id: String(cursor) } : {}) })}`,
    )
      .then((page) => {
        setItems((existing) => (cursor && existing ? [...existing, ...page.items] : page.items));
        setTotal(page.total);
        setNext(page.prochain_id);
      })
      .catch((error: unknown) =>
        setInfo({
          kind: 'error',
          text: error instanceof Error ? error.message : 'Journal indisponible.',
        }),
      );
  };
  useEffect(() => {
    load(empty);
  }, []);
  const submit = (event: React.FormEvent): void => {
    event.preventDefault();
    setApplied(filters);
    setItems(null);
    setInfo(null);
    load(filters);
  };
  const reset = (): void => {
    setFilters(empty);
    setApplied(empty);
    setItems(null);
    setInfo(null);
    load(empty);
  };
  const verify = async (): Promise<void> => {
    setInfo(null);
    try {
      setIntegrity(await api('/audit/verify'));
    } catch (error) {
      setInfo({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Vérification impossible.',
      });
    }
  };
  const exportAs = async (format: 'csv' | 'json'): Promise<void> => {
    setBusy(true);
    setInfo(null);
    try {
      const response = await fetch(`/api/v1/audit/export?${query(applied, { format })}`, {
        credentials: 'include',
        headers: { 'x-csrf-token': await csrf() },
      });
      if (!response.ok) throw new Error('Export impossible.');
      const blob = await response.blob();
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = `journal-audit.${format}`;
      link.click();
      URL.revokeObjectURL(link.href);
      setInfo({
        kind: 'ok',
        text: `Export ${format.toUpperCase()} téléchargé · ${response.headers.get('X-Audit-Total') ?? '?'} entrées · signature HMAC-SHA256 ${response.headers.get('X-Audit-Signature') ?? ''}`,
      });
    } catch (error) {
      setInfo({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Export impossible.',
      });
    } finally {
      setBusy(false);
    }
  };
  const field = (name: keyof Filters, label: string, type = 'text'): React.JSX.Element => (
    <label>
      {label}
      <input
        type={type}
        value={filters[name]}
        onChange={(e) => setFilters({ ...filters, [name]: e.target.value })}
      />
    </label>
  );
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Journal d’audit</h1>
          <p>
            Chaque action est liée à la précédente par une empreinte : toute altération est
            détectée.
          </p>
        </div>
        <div className="heading-actions">
          <button className="secondary-button" disabled={busy} onClick={() => void exportAs('csv')}>
            Exporter en CSV
          </button>
          <button
            className="secondary-button"
            disabled={busy}
            onClick={() => void exportAs('json')}
          >
            Exporter en JSON
          </button>
          <button className="primary-button" onClick={() => void verify()}>
            Vérifier la chaîne
          </button>
        </div>
      </div>
      {integrity && (
        <p role="status" className={`flows-message ${integrity.valide ? 'ok' : 'error'}`}>
          {integrity.valide
            ? `Chaîne valide · ${integrity.total} entrées vérifiées.`
            : `Chaîne altérée à l’entrée ${integrity.invalide_a ?? '?'}.`}
        </p>
      )}
      {info && (
        <p
          role={info.kind === 'error' ? 'alert' : 'status'}
          className={`flows-message ${info.kind}`}
        >
          {info.text}
        </p>
      )}
      <form
        className="panel flows-form audit-filters"
        onSubmit={submit}
        aria-label="Filtres du journal"
      >
        {field('auteur', 'Auteur (e-mail)')}
        {field('action', 'Action (début)')}
        <label>
          Résultat
          <select
            value={filters.resultat}
            onChange={(e) => setFilters({ ...filters, resultat: e.target.value })}
          >
            <option value="">Tous</option>
            <option value="succes">Succès</option>
            <option value="echec">Échec</option>
            <option value="refus">Refus</option>
          </select>
        </label>
        {field('cible_type', 'Type de cible')}
        {field('depuis', 'Depuis', 'datetime-local')}
        {field('jusqua', 'Jusqu’à', 'datetime-local')}
        <div className="flows-actions">
          <button className="primary-button">Filtrer</button>
          <button type="button" className="secondary-button" onClick={reset}>
            Réinitialiser
          </button>
        </div>
      </form>
      <div className="panel table-panel">
        {!items ? (
          <p className="monitoring-empty" role="status">
            Chargement du journal…
          </p>
        ) : (
          <>
            <table>
              <thead>
                <tr>
                  <th>Heure</th>
                  <th>Auteur</th>
                  <th>Action</th>
                  <th>Cible</th>
                  <th>Résultat</th>
                  <th>Empreinte</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id}>
                    <td>
                      {new Intl.DateTimeFormat('fr-FR', {
                        dateStyle: 'short',
                        timeStyle: 'medium',
                      }).format(new Date(item.horodatage))}
                    </td>
                    <td>{item.auteur_email}</td>
                    <td>{item.action}</td>
                    <td>
                      {item.cible_type} · {String(item.cible_id).slice(0, 8)}
                    </td>
                    <td>{resultLabel[item.resultat] ?? item.resultat}</td>
                    <td className="mono">{item.hash.slice(0, 12)}…</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {items.length === 0 && (
              <p className="monitoring-empty">Aucune entrée ne correspond à ces filtres.</p>
            )}
            <div className="table-footer">
              <b>{items.length}</b> sur <b>{total}</b> entrées
              {next && (
                <button className="secondary-button" onClick={() => load(applied, next)}>
                  Charger plus
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </>
  );
}
