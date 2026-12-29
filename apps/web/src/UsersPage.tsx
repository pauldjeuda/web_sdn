import { useEffect, useState } from 'react';
import './flows.css';
import { api, send } from './http';

type Role = 'observateur' | 'operateur' | 'administrateur';
type AdminUser = {
  id: string;
  nom: string;
  email: string;
  role: Role;
  etat: 'actif' | 'desactive';
  derniere_connexion: string | null;
};
type Secret = { titre: string; email: string; motDePasse: string };
const errorText: Record<string, string> = {
  LAST_ADMIN: 'La plateforme doit conserver au moins un administrateur actif.',
  SELF_ACTION_FORBIDDEN: 'Cette action n’est pas possible sur votre propre compte.',
  NAME_ALREADY_USED: 'Cette adresse e-mail est déjà utilisée.',
  ACCOUNT_DISABLED: 'Réactivez le compte avant de réinitialiser son mot de passe.',
};
const message = (error: unknown, fallback: string): string => {
  const text = error instanceof Error ? error.message : '';
  return errorText[text] ?? (text && !/^HTTP \d+$/.test(text) ? text : fallback);
};

export function UsersPage({ currentUserId }: { currentUserId: string }): React.JSX.Element {
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('observateur');
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [secret, setSecret] = useState<Secret | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<AdminUser | null>(null);
  const [busy, setBusy] = useState(false);
  const refresh = (): void => {
    void api<{ items: AdminUser[] }>('/users')
      .then((result) => setUsers(result.items))
      .catch((error: unknown) =>
        setFeedback({ kind: 'error', text: message(error, 'Comptes indisponibles.') }),
      );
  };
  useEffect(refresh, []);
  const run = async (task: () => Promise<void>, fallback: string): Promise<void> => {
    setBusy(true);
    setFeedback(null);
    try {
      await task();
      refresh();
    } catch (error) {
      setFeedback({ kind: 'error', text: message(error, fallback) });
    } finally {
      setBusy(false);
    }
  };
  const create = (event: React.FormEvent): void => {
    event.preventDefault();
    void run(async () => {
      const result = await send<{ mot_de_passe_initial: string }>('POST', '/users', {
        nom: name,
        email,
        role,
      });
      setSecret({ titre: 'Compte créé', email, motDePasse: result.mot_de_passe_initial });
      setName('');
      setEmail('');
    }, 'Création impossible.');
  };
  const reset = (item: AdminUser): void => {
    void run(async () => {
      const result = await send<{ mot_de_passe_initial: string }>(
        'POST',
        `/users/${item.id}/reset-password`,
      );
      setSecret({
        titre: 'Mot de passe réinitialisé',
        email: item.email,
        motDePasse: result.mot_de_passe_initial,
      });
    }, 'Réinitialisation impossible.');
  };
  const patch = (item: AdminUser, body: Record<string, string>): void => {
    void run(async () => {
      await send('PATCH', `/users/${item.id}`, body);
      setFeedback({ kind: 'ok', text: 'Compte mis à jour.' });
    }, 'Modification impossible.');
  };
  const remove = (item: AdminUser): void => {
    setConfirmDelete(null);
    void run(async () => {
      await send('DELETE', `/users/${item.id}`);
      setFeedback({ kind: 'ok', text: `Le compte de ${item.nom} a été supprimé.` });
    }, 'Suppression impossible.');
  };
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Utilisateurs</h1>
          <p>Créez les comptes, attribuez les rôles et gérez leur cycle de vie.</p>
        </div>
      </div>
      {feedback && (
        <p
          role={feedback.kind === 'error' ? 'alert' : 'status'}
          className={`flows-message ${feedback.kind}`}
        >
          {feedback.text}
        </p>
      )}
      {secret && (
        <section
          className="panel flows-form secret-panel"
          role="alert"
          aria-labelledby="secret-title"
        >
          <h3 id="secret-title">{secret.titre}</h3>
          <p>
            Mot de passe initial de <strong>{secret.email}</strong>. Il n’est affiché qu’une seule
            fois et ne peut pas être retrouvé : transmettez-le maintenant, l’utilisateur devra le
            changer à sa première connexion.
          </p>
          <p>
            <code className="secret-value" data-testid="initial-password">
              {secret.motDePasse}
            </code>
          </p>
          <div className="flows-actions">
            <button
              className="secondary-button"
              onClick={() => void navigator.clipboard?.writeText(secret.motDePasse)}
            >
              Copier
            </button>
            <button className="primary-button" onClick={() => setSecret(null)}>
              J’ai transmis le mot de passe
            </button>
          </div>
        </section>
      )}
      <section className="panel table-panel">
        <div className="panel-heading">
          <div>
            <h2>Inviter un utilisateur</h2>
          </div>
        </div>
        <form className="machine-create-form" onSubmit={create}>
          <label>
            Nom
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              minLength={2}
              maxLength={100}
            />
          </label>
          <label>
            Adresse e-mail
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </label>
          <label>
            Rôle
            <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
              <option value="observateur">Observateur</option>
              <option value="operateur">Opérateur</option>
              <option value="administrateur">Administrateur</option>
            </select>
          </label>
          <button className="primary-button" disabled={busy}>
            Créer le compte
          </button>
        </form>
      </section>
      {confirmDelete && (
        <section className="panel flows-form" role="alertdialog" aria-labelledby="delete-title">
          <h3 id="delete-title">Supprimer le compte de {confirmDelete.nom} ?</h3>
          <p>
            Le compte ne pourra plus se connecter. Les opérations et le journal d’audit qui le
            mentionnent sont conservés.
          </p>
          <div className="flows-actions">
            <button className="primary-button" onClick={() => remove(confirmDelete)}>
              Supprimer définitivement
            </button>
            <button className="secondary-button" onClick={() => setConfirmDelete(null)}>
              Annuler
            </button>
          </div>
        </section>
      )}
      <div className="panel table-panel">
        {!users ? (
          <p className="monitoring-empty" role="status">
            Chargement des comptes…
          </p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Nom</th>
                <th>Adresse e-mail</th>
                <th>Rôle</th>
                <th>État</th>
                <th>Dernière connexion</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {users.map((item) => {
                const self = item.id === currentUserId;
                return (
                  <tr key={item.id}>
                    <td>
                      <strong>{item.nom}</strong>
                      {self && <small> (vous)</small>}
                    </td>
                    <td>{item.email}</td>
                    <td>
                      <select
                        aria-label={`Rôle de ${item.nom}`}
                        value={item.role}
                        disabled={busy}
                        onChange={(e) => patch(item, { role: e.target.value })}
                      >
                        <option value="observateur">Observateur</option>
                        <option value="operateur">Opérateur</option>
                        <option value="administrateur">Administrateur</option>
                      </select>
                    </td>
                    <td>{item.etat === 'actif' ? 'Actif' : 'Désactivé'}</td>
                    <td>
                      {item.derniere_connexion
                        ? new Intl.DateTimeFormat('fr-FR', {
                            dateStyle: 'short',
                            timeStyle: 'short',
                          }).format(new Date(item.derniere_connexion))
                        : 'Jamais'}
                    </td>
                    <td>
                      <div className="flows-actions">
                        <button
                          className="secondary-button"
                          disabled={busy || self}
                          onClick={() =>
                            patch(item, { etat: item.etat === 'actif' ? 'desactive' : 'actif' })
                          }
                        >
                          {item.etat === 'actif' ? 'Désactiver' : 'Réactiver'}
                        </button>
                        <button
                          className="secondary-button"
                          disabled={busy || self || item.etat !== 'actif'}
                          onClick={() => reset(item)}
                        >
                          Réinitialiser le mot de passe
                        </button>
                        <button
                          className="secondary-button"
                          disabled={busy || self}
                          onClick={() => setConfirmDelete(item)}
                        >
                          Supprimer
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
