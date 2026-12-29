import { operationName } from './operation-labels';
import { useState } from 'react';
import './flows.css';
import { api, send } from './http';

type Operation = {
  id: string;
  type: string;
  cible_type: string;
  cible_id: string;
  statut: string;
  cree_le: string;
  annulee_par_id: string | null;
  erreur?: { detail?: string } | string | null;
};
type Step = {
  ordre: number;
  operation_id: string;
  type: string;
  cible_type: string;
  cible_id: string;
  action: string;
};
type Preview = {
  operation_id: string;
  plan: Step[];
  dependantes: Step[];
  cascade_requise: boolean;
};
const ROLLBACKABLE = new Set([
  'creer_switch',
  'supprimer_switch',
  'creer_lien',
  'supprimer_lien',
  'creer_machine',
  'supprimer_machine',
  'modifier_machine',
  'demarrer_machine',
  'arreter_machine',
  'appliquer_regle',
  'supprimer_regle',
  'appliquer_modele',
  'retirer_modele',
]);
const statutLabel: Record<string, string> = {
  en_attente: 'En attente',
  validation: 'Validation',
  application: 'Application',
  verification: 'Vérification',
  appliquee: 'Appliquée',
  refusee: 'Refusée',
  retour_arriere: 'Retour arrière',
  annulee: 'Annulée automatiquement',
  echec: 'Échec',
};
const errorText: Record<string, string> = {
  DEPENDENT_OPERATIONS: 'Des opérations plus récentes en dépendent.',
  OPERATION_NOT_ROLLBACKABLE: 'Cette opération ne peut pas être annulée.',
  TARGET_BUSY: 'Une opération est déjà en cours sur ces éléments.',
};

function PageHeading({
  title,
  description,
}: {
  title: string;
  description: string;
}): React.JSX.Element {
  return (
    <div className="page-heading">
      <div>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
    </div>
  );
}

export function OperationsPage({
  operations,
  canOperate = true,
}: {
  operations: Operation[];
  canOperate?: boolean;
}): React.JSX.Element {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [cascade, setCascade] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  async function open(id: string): Promise<void> {
    setMessage(null);
    setCascade(false);
    try {
      setPreview(await api<Preview>(`/operations/${id}/rollback-preview`));
    } catch (error) {
      setPreview(null);
      setMessage({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Aperçu indisponible.',
      });
    }
  }
  async function confirm(): Promise<void> {
    if (!preview) return;
    setBusy(true);
    setMessage(null);
    try {
      const result = await send<{ operation_id: string }>(
        'POST',
        `/operations/${preview.operation_id}/rollback`,
        { cascade },
      );
      let outcome = 'délai dépassé';
      for (let attempt = 0; attempt < 120; attempt += 1) {
        const op = await api<{ statut: string; erreur?: { detail?: string } | string | null }>(
          `/operations/${result.operation_id}`,
        );
        if (['appliquee', 'refusee', 'annulee', 'echec'].includes(op.statut)) {
          outcome =
            op.statut === 'appliquee'
              ? 'ok'
              : `${op.statut}${op.erreur ? ` : ${typeof op.erreur === 'string' ? op.erreur : (op.erreur.detail ?? '')}` : ''}`;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      setMessage(
        outcome === 'ok'
          ? { kind: 'ok', text: 'Retour arrière effectué et vérifié.' }
          : { kind: 'error', text: `Le retour arrière n’a pas abouti (${outcome}).` },
      );
      setPreview(null);
    } catch (error) {
      setMessage({
        kind: 'error',
        text: errorText[(error as Error).message] ?? (error as Error).message,
      });
    } finally {
      setBusy(false);
    }
  }
  const rollbackable = (item: Operation): boolean =>
    canOperate &&
    item.statut === 'appliquee' &&
    !item.annulee_par_id &&
    ROLLBACKABLE.has(item.type);

  return (
    <>
      <PageHeading
        title="Opérations"
        description="Chaque changement suit une validation, une application et une vérification ; il peut être annulé."
      />
      {message && (
        <p
          role={message.kind === 'error' ? 'alert' : 'status'}
          className={`flows-message ${message.kind}`}
        >
          {message.text}
        </p>
      )}
      {preview && (
        <section className="panel flows-form" aria-labelledby="rollback-title">
          <h3 id="rollback-title">Annuler cette opération</h3>
          <ol className="rollback-plan">
            {preview.plan.map((step) => (
              <li key={step.operation_id}>
                <b>{step.action}</b>{' '}
                <small>
                  ({operationName(step.type)} · {step.cible_id.slice(0, 8)})
                </small>
              </li>
            ))}
          </ol>
          {preview.cascade_requise && (
            <>
              <p className="flows-message warn">
                ⚠ {preview.dependantes.length} opération(s) plus récente(s) dépendent de celle-ci
                et seront annulées d’abord.
              </p>
              <label className="flows-ack">
                <input
                  type="checkbox"
                  checked={cascade}
                  onChange={(e) => setCascade(e.target.checked)}
                />{' '}
                Je confirme l’annulation en cascade
              </label>
            </>
          )}
          <div className="flows-actions">
            <button
              className="primary-button"
              disabled={busy || (preview.cascade_requise && !cascade)}
              onClick={() => void confirm()}
            >
              {busy ? 'Annulation…' : 'Confirmer l’annulation'}
            </button>
            <button className="secondary-button" disabled={busy} onClick={() => setPreview(null)}>
              Fermer
            </button>
          </div>
        </section>
      )}
      <div className="panel table-panel">
        <table>
          <thead>
            <tr>
              <th>Opération</th>
              <th>Cible</th>
              <th>État</th>
              <th>Date</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {operations.map((item) => (
              <tr key={item.id}>
                <td>
                  <strong>{operationName(item.type)}</strong>
                  <small className="mono">{item.id.slice(0, 8)}</small>
                </td>
                <td>
                  {item.cible_type} · {item.cible_id.slice(0, 8)}
                </td>
                <td>
                  <span className="status-pill">
                    {item.annulee_par_id ? 'Annulée' : (statutLabel[item.statut] ?? item.statut)}
                  </span>
                  {item.erreur && (
                    <small>
                      {typeof item.erreur === 'string' ? item.erreur : item.erreur.detail}
                    </small>
                  )}
                </td>
                <td>
                  {new Intl.DateTimeFormat('fr-FR', {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  }).format(new Date(item.cree_le))}
                </td>
                <td>
                  {rollbackable(item) && (
                    <button className="secondary-button" onClick={() => void open(item.id)}>
                      Annuler
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {operations.length === 0 && (
          <div className="empty-operations">
            <strong>Aucune opération pour le moment.</strong>
            <p>Les changements demandés apparaîtront ici.</p>
          </div>
        )}
      </div>
    </>
  );
}
