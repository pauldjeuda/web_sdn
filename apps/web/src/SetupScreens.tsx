import { useEffect, useState } from 'react';
import { csrf } from './http';

export type SetupState =
  | { kind: 'ready' }
  | { kind: 'create'; local: boolean }
  | { kind: 'installing'; message: string; error: string | null; step: number; total: number };

/** État de la première installation. L'API peut ne pas encore exister : la progression vient alors d'un fichier servi par nginx. */
export async function readSetup(): Promise<SetupState> {
  try {
    const response = await fetch('/api/v1/setup/status', { credentials: 'include' });
    if (response.ok) {
      const status = (await response.json()) as {
        administrateur_a_creer: boolean;
        depuis_hote: boolean;
      };
      return status.administrateur_a_creer
        ? { kind: 'create', local: status.depuis_hote }
        : { kind: 'ready' };
    }
  } catch {
    /* API pas encore démarrée */
  }
  try {
    const progress = (await fetch('/installation.json', { cache: 'no-store' }).then((r) =>
      r.json(),
    )) as { etape: number; total: number; message: string; erreur: string | null };
    return {
      kind: 'installing',
      message: progress.message,
      error: progress.erreur,
      step: progress.etape,
      total: progress.total,
    };
  } catch {
    return { kind: 'ready' };
  }
}

export function InstallingScreen({
  state,
}: {
  state: Extract<SetupState, { kind: 'installing' }>;
}): React.JSX.Element {
  return (
    <main className="password-gate">
      <div className="login-card">
        <span className="eyebrow">INSTALLATION</span>
        <h1>
          {state.error ? 'L’installation a rencontré un problème.' : 'La plateforme se prépare.'}
        </h1>
        <p role="status">{state.message}</p>
        <progress aria-label="Progression de l’installation" value={state.step} max={state.total} />
        {state.error ? (
          <p role="alert" className="form-error">
            {state.error} Une nouvelle tentative est lancée automatiquement.
          </p>
        ) : (
          <p>Cette page s’actualise toute seule. Vous n’avez rien à faire.</p>
        )}
      </div>
    </main>
  );
}

export function CreateAdmin<User>({
  local,
  onDone,
}: {
  local: boolean;
  onDone: (user: User) => void;
}): React.JSX.Element {
  const [nom, setNom] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    document.title = 'Première connexion · Atelier SDN';
  }, []);
  if (!local)
    return (
      <main className="password-gate">
        <div className="login-card">
          <span className="eyebrow">PREMIÈRE CONNEXION</span>
          <h1>Continuez sur l’hôte.</h1>
          <p>
            Par sécurité, le premier administrateur se crée depuis la machine où la plateforme est
            installée : ouvrez-y « Atelier SDN » dans le menu des applications.
          </p>
        </div>
      </main>
    );
  const submit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    setError('');
    if (password !== confirm) {
      setError('Les deux mots de passe sont différents.');
      return;
    }
    setBusy(true);
    try {
      const response = await fetch('/api/v1/setup/admin', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': await csrf() },
        body: JSON.stringify({ nom, email, password }),
      });
      const result = (await response.json()) as { user?: User; detail?: string };
      if (!response.ok || !result.user) throw new Error(result.detail ?? 'Création impossible.');
      onDone(result.user);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Création impossible.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="password-gate">
      <div className="login-card">
        <span className="eyebrow">PREMIÈRE CONNEXION</span>
        <h1>Créez votre compte administrateur.</h1>
        <p>Ce compte gérera la plateforme, l’hôte et les autres utilisateurs.</p>
        <form onSubmit={(event) => void submit(event)}>
          <label>
            Nom
            <input
              required
              minLength={2}
              autoComplete="name"
              value={nom}
              onChange={(event) => setNom(event.target.value)}
            />
          </label>
          <label>
            Adresse e-mail
            <input
              required
              type="email"
              autoComplete="username"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          <label>
            Mot de passe (12 caractères minimum)
            <input
              required
              type="password"
              minLength={12}
              autoComplete="new-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
          <label>
            Confirmez le mot de passe
            <input
              required
              type="password"
              minLength={12}
              autoComplete="new-password"
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
            />
          </label>
          {error && (
            <p role="alert" className="form-error">
              {error}
            </p>
          )}
          <button className="primary-button" disabled={busy}>
            {busy ? 'Création…' : 'Créer le compte et continuer'}
          </button>
        </form>
      </div>
    </main>
  );
}
