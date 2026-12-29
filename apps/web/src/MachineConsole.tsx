import { useEffect, useRef, useState } from 'react';
import { send } from './http';

type ConsoleReply =
  | { mode: 'simulee'; message: string; lignes: string[] }
  | { mode: 'vnc'; ticket: string; ws_path: string; expire_dans_s: number };
type RfbLike = {
  disconnect: () => void;
  addEventListener: (
    name: string,
    handler: (event: { detail?: { clean?: boolean } }) => void,
  ) => void;
  scaleViewport: boolean;
};

/** Console d'une machine : console factice explicite en mode simulé, noVNC (ticket à usage unique) en mode réel. */
export function MachineConsole({
  machineId,
  name,
  onClose,
}: {
  machineId: string;
  name: string;
  onClose: () => void;
}): React.JSX.Element {
  const [reply, setReply] = useState<ConsoleReply | null>(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('Connexion…');
  const screen = useRef<HTMLDivElement>(null);
  useEffect(() => {
    void send<ConsoleReply>('POST', `/topology/machines/${machineId}/console`)
      .then(setReply)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Console indisponible.'));
  }, [machineId]);
  useEffect(() => {
    if (reply?.mode !== 'vnc' || !screen.current) return;
    let rfb: RfbLike | undefined;
    let cancelled = false;
    void import('@novnc/novnc')
      .then((module) => {
        if (cancelled || !screen.current) return;
        const RFB = (
          module as unknown as {
            default: new (target: HTMLElement, url: string, options?: object) => RfbLike;
          }
        ).default;
        rfb = new RFB(
          screen.current,
          `wss://${location.host}${reply.ws_path}?ticket=${encodeURIComponent(reply.ticket)}`,
          { wsProtocols: ['binary'] },
        );
        rfb.scaleViewport = true;
        rfb.addEventListener('connect', () => setStatus('Connecté'));
        rfb.addEventListener('disconnect', (event) =>
          setStatus(event.detail?.clean ? 'Session terminée' : 'Connexion perdue'),
        );
      })
      .catch(() => setError('Le client de console n’a pas pu être chargé.'));
    return () => {
      cancelled = true;
      rfb?.disconnect();
    };
  }, [reply]);
  return (
    <div
      className="console-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`Console de ${name}`}
    >
      <div className="console-box">
        <header>
          <b>Console · {name}</b>
          <button type="button" onClick={onClose} aria-label="Fermer la console">
            ✕
          </button>
        </header>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {!reply && !error && <p className="muted">Ouverture de la console…</p>}
        {reply?.mode === 'simulee' && (
          <div className="console-fake">
            <p className="warn" role="status">
              <b>Console factice.</b> {reply.message}
            </p>
            <pre aria-label="Sortie simulée">{reply.lignes.join('\n')}</pre>
          </div>
        )}
        {reply?.mode === 'vnc' && (
          <>
            <p className="muted" role="status">
              {status}
            </p>
            <div ref={screen} className="console-screen" />
          </>
        )}
      </div>
    </div>
  );
}
