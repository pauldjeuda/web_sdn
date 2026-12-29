import { useCallback, useEffect, useMemo, useState } from 'react';
import './flows.css';
import { api, send } from './http';

type Role = 'observateur' | 'operateur' | 'administrateur';
type Machine = { id: string; nom: string; ip: string; switch_id?: string };
type SwitchInfo = { id: string; nom: string };
type Flow = {
  id: number;
  switch_id: string;
  nom: string;
  priorite: number;
  table_id: number;
  criteres: Record<string, unknown>;
  actions: Array<{ type: string; port?: string | number }>;
  etat: 'brouillon' | 'applique' | 'desynchronise' | 'supprime';
  statut_sync: 'a_appliquer' | 'applique' | 'ecart' | 'erreur';
  source: string;
};
type Conflict = { code: string; severity: string; rules: string[] };
type Preview = {
  violations: Conflict[];
  avertissements: Conflict[];
  requires_acknowledgement: boolean;
  impact: Array<{ src: string; dst: string; avant: boolean; apres: boolean }>;
};
type Proto = 'tous' | 'tcp' | 'udp' | 'icmp';
const ANY = '*';
const conflictText: Record<string, string> = {
  RULE_DUPLICATE: 'Une règle identique est déjà appliquée.',
  RULE_CONTRADICTION: 'Cette règle contredit une règle appliquée de même priorité.',
  RULE_SHADOWED: 'Une règle plus prioritaire masque en partie celle-ci.',
  RULE_SHADOWS: 'Cette règle masque en partie une règle moins prioritaire.',
  VALIDATION_FAILED: 'La règle est incohérente (critères ou actions).',
  GOTO_TABLE_INVALID: 'La table cible doit être strictement supérieure.',
};
const etatLabel: Record<string, string> = {
  brouillon: 'Brouillon',
  applique: 'Appliquée',
  desynchronise: 'Désynchronisée',
  supprime: 'Supprimée',
};
const syncLabel: Record<string, string> = {
  a_appliquer: 'À appliquer',
  applique: 'Synchronisée',
  ecart: 'Écart avec le réel',
  erreur: 'Erreur',
};

export function describeRule(
  flow: Pick<Flow, 'criteres' | 'actions'>,
  machines: Machine[],
): string {
  const c = flow.criteres;
  const name = (ip: unknown): string => machines.find((m) => m.ip === ip)?.nom ?? String(ip);
  const who = c.ipv4_src ? name(c.ipv4_src) : 'Toute machine';
  const to = c.ipv4_dst ? name(c.ipv4_dst) : 'toute machine';
  const proto =
    c.ip_proto === 6
      ? 'TCP'
      : c.ip_proto === 17
        ? 'UDP'
        : c.ip_proto === 1
          ? 'ICMP'
          : 'tout le trafic';
  const port = c.tcp_dst ?? c.udp_dst;
  const what = port !== undefined ? `${proto} port ${String(port)}` : proto;
  const drop = flow.actions.some((a) => a.type === 'drop');
  return `${who} → ${to} · ${what} · ${drop ? 'bloqué' : 'autorisé'}`;
}

export function FlowsPage({
  machines,
  switches,
  role,
}: {
  machines: Machine[];
  switches: SwitchInfo[];
  role: Role;
}): React.JSX.Element {
  const canEdit = role !== 'observateur';
  const [flows, setFlows] = useState<Flow[]>([]);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [switchId, setSwitchId] = useState(switches[0]?.id ?? '');
  const [src, setSrc] = useState(ANY);
  const [dst, setDst] = useState(ANY);
  const [proto, setProto] = useState<Proto>('tous');
  const [port, setPort] = useState('');
  const [verdict, setVerdict] = useState<'bloquer' | 'autoriser'>('bloquer');
  const [priority, setPriority] = useState(200);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewError, setPreviewError] = useState('');
  const [ack, setAck] = useState(false);
  const withIp = machines.filter((m) => m.ip);
  const nameOf = (id: string): string => switches.find((s) => s.id === id)?.nom ?? id;

  const load = useCallback(async () => {
    const result = await api<{ items: Flow[] }>('/flows');
    setFlows(result.items);
  }, []);
  useEffect(() => {
    void load().catch(() =>
      setMessage({ kind: 'error', text: 'Impossible de charger les règles.' }),
    );
  }, [load]);
  // Le switch choisi doit toujours exister dans la topologie courante (elle peut être rechargée après le premier affichage).
  useEffect(() => {
    if (switches[0] && !switches.some((s) => s.id === switchId)) setSwitchId(switches[0].id);
  }, [switches, switchId]);
  useEffect(() => {
    if (src !== ANY && !machines.some((m) => m.id === src)) setSrc(ANY);
    if (dst !== ANY && !machines.some((m) => m.id === dst)) setDst(ANY);
  }, [machines, src, dst]);

  const rule = useMemo(() => {
    const criteres: Record<string, unknown> = {};
    const ipOf = (id: string): string | undefined => withIp.find((m) => m.id === id)?.ip;
    if (src !== ANY && ipOf(src)) criteres.ipv4_src = ipOf(src);
    if (dst !== ANY && ipOf(dst)) criteres.ipv4_dst = ipOf(dst);
    if (proto === 'icmp') criteres.ip_proto = 1;
    if (proto === 'tcp' || proto === 'udp') {
      criteres.ip_proto = proto === 'tcp' ? 6 : 17;
      if (port) criteres[proto === 'tcp' ? 'tcp_dst' : 'udp_dst'] = Number(port);
    }
    if (Object.keys(criteres).length) criteres.eth_type = 0x0800;
    const label = `${src === ANY ? 'tous' : withIp.find((m) => m.id === src)?.nom}-${dst === ANY ? 'tous' : withIp.find((m) => m.id === dst)?.nom}-${proto}${port ? `-${port}` : ''}-${verdict}`;
    return {
      switch_id: switchId,
      nom: label.slice(0, 100),
      priorite: priority,
      table_id: 0,
      criteres,
      actions: verdict === 'bloquer' ? [{ type: 'drop' }] : [{ type: 'output', port: 'NORMAL' }],
    };
  }, [src, dst, proto, port, verdict, priority, switchId, withIp]);

  useEffect(() => {
    if (!canEdit || !switchId) return undefined;
    setAck(false);
    const timer = setTimeout(() => {
      void send<Preview>('POST', '/flows/preview', rule)
        .then((result) => {
          setPreview(result);
          setPreviewError('');
        })
        .catch((error: Error) => {
          setPreview(null);
          setPreviewError(error.message);
        });
    }, 300);
    return () => clearTimeout(timer);
  }, [rule, canEdit, switchId]);

  async function track(operationId: string): Promise<string> {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const op = await api<{ statut: string; erreur?: { detail?: string } | string | null }>(
        `/operations/${operationId}`,
      );
      if (['appliquee', 'refusee', 'annulee', 'echec'].includes(op.statut))
        return op.statut === 'appliquee'
          ? 'ok'
          : `${op.statut}${op.erreur ? ` : ${typeof op.erreur === 'string' ? op.erreur : (op.erreur.detail ?? '')}` : ''}`;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    return 'délai dépassé';
  }
  async function run(
    action: () => Promise<{ operation_id?: string } | undefined>,
    success: string,
  ): Promise<void> {
    setBusy(true);
    setMessage(null);
    try {
      const result = await action();
      const outcome = result?.operation_id ? await track(result.operation_id) : 'ok';
      setMessage(
        outcome === 'ok'
          ? { kind: 'ok', text: success }
          : { kind: 'error', text: `L’opération n’a pas abouti (${outcome}).` },
      );
    } catch (error) {
      setMessage({ kind: 'error', text: (error as Error).message });
    } finally {
      setBusy(false);
      await load().catch(() => undefined);
    }
  }
  const create = (): Promise<void> =>
    run(async () => {
      await send('POST', '/flows', { ...rule, acknowledgeWarnings: ack });
      return undefined;
    }, 'Brouillon créé : relisez-le puis appliquez-le.');
  const apply = (flow: Flow): Promise<void> =>
    run(
      () => send('POST', `/flows/${flow.id}/apply`, { acknowledgeWarnings: true }),
      `La règle « ${flow.nom} » est appliquée.`,
    );
  const reapply = (flow: Flow): Promise<void> =>
    run(
      () => send('POST', `/flows/${flow.id}/reapply`, {}),
      `La règle « ${flow.nom} » est réappliquée et vérifiée.`,
    );
  const remove = (flow: Flow): Promise<void> =>
    run(
      async () => send<{ operation_id?: string }>('DELETE', `/flows/${flow.id}`),
      `La règle « ${flow.nom} » est retirée.`,
    );

  const blocked =
    !preview ||
    preview.violations.length > 0 ||
    (preview.requires_acknowledgement && !ack) ||
    (proto === 'tous' && port !== '') ||
    busy;
  const grouped = switches
    .map((s) => ({
      sw: s,
      items: flows.filter((f) => f.switch_id === s.id).sort((x, y) => y.priorite - x.priorite),
    }))
    .filter((g) => g.items.length);

  return (
    <div className="flows-page">
      {message && (
        <p
          role={message.kind === 'error' ? 'alert' : 'status'}
          className={`flows-message ${message.kind}`}
        >
          {message.text}
        </p>
      )}
      {canEdit && (
        <section className="panel flows-form" aria-labelledby="flows-new">
          <h3 id="flows-new">Nouvelle règle de circulation</h3>
          <div className="flows-steps">
            <fieldset>
              <legend>1 · Qui</legend>
              <label>
                Machine source
                <select
                  aria-label="Machine source"
                  value={src}
                  onChange={(e) => setSrc(e.target.value)}
                >
                  <option value={ANY}>Toutes les machines</option>
                  {withIp.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.nom} ({m.ip})
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Switch
                <select
                  aria-label="Switch"
                  value={switchId}
                  onChange={(e) => setSwitchId(e.target.value)}
                >
                  {switches.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.nom}
                    </option>
                  ))}
                </select>
              </label>
            </fieldset>
            <fieldset>
              <legend>2 · Vers qui</legend>
              <label>
                Machine destination
                <select
                  aria-label="Machine destination"
                  value={dst}
                  onChange={(e) => setDst(e.target.value)}
                >
                  <option value={ANY}>Toutes les machines</option>
                  {withIp.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.nom} ({m.ip})
                    </option>
                  ))}
                </select>
              </label>
            </fieldset>
            <fieldset>
              <legend>3 · Quoi faire</legend>
              <label>
                Protocole
                <select
                  aria-label="Protocole"
                  value={proto}
                  onChange={(e) => {
                    setProto(e.target.value as Proto);
                    setPort('');
                  }}
                >
                  <option value="tous">Tout le trafic</option>
                  <option value="tcp">TCP</option>
                  <option value="udp">UDP</option>
                  <option value="icmp">ICMP (ping)</option>
                </select>
              </label>
              {(proto === 'tcp' || proto === 'udp') && (
                <label>
                  Port de destination
                  <input
                    aria-label="Port de destination"
                    type="number"
                    min={1}
                    max={65535}
                    value={port}
                    onChange={(e) => setPort(e.target.value)}
                    placeholder="ex. 5001"
                  />
                </label>
              )}
              <label>
                Action
                <select
                  aria-label="Action"
                  value={verdict}
                  onChange={(e) => setVerdict(e.target.value as 'bloquer' | 'autoriser')}
                >
                  <option value="bloquer">Bloquer</option>
                  <option value="autoriser">Autoriser</option>
                </select>
              </label>
              <label>
                Priorité
                <input
                  aria-label="Priorité"
                  type="number"
                  min={0}
                  max={65535}
                  value={priority}
                  onChange={(e) => setPriority(Number(e.target.value))}
                />
              </label>
              <small>
                Une priorité plus grande l’emporte. Une règle plus prioritaire masque les autres.
              </small>
            </fieldset>
          </div>
          <div className="flows-preview" aria-live="polite">
            <h4>Aperçu d’impact</h4>
            {previewError && (
              <p className="flows-message error" role="alert">
                {previewError}
              </p>
            )}
            {preview && (
              <>
                <ul className="flows-impact">
                  {preview.impact.length === 0 ? (
                    <li>Aucune communication entre machines ne change.</li>
                  ) : (
                    preview.impact.map((i) => (
                      <li key={`${i.src}-${i.dst}`}>
                        {machines.find((m) => m.id === i.src)?.nom ?? i.src} →{' '}
                        {machines.find((m) => m.id === i.dst)?.nom ?? i.dst} :{' '}
                        {i.avant ? 'joignable' : 'bloqué'} ⇒{' '}
                        <b>{i.apres ? 'joignable' : 'bloqué'}</b>
                      </li>
                    ))
                  )}
                </ul>
                {preview.violations.map((v, i) => (
                  <p key={`v${i}`} className="flows-message error" role="alert">
                    ⛔ {conflictText[v.code] ?? v.code}
                  </p>
                ))}
                {preview.avertissements.map((v, i) => (
                  <p key={`w${i}`} className="flows-message warn">
                    ⚠ {conflictText[v.code] ?? v.code}
                  </p>
                ))}
                {preview.requires_acknowledgement && (
                  <label className="flows-ack">
                    <input
                      type="checkbox"
                      checked={ack}
                      onChange={(e) => setAck(e.target.checked)}
                    />{' '}
                    J’ai pris connaissance des avertissements
                  </label>
                )}
              </>
            )}
            <button className="primary-button" disabled={blocked} onClick={() => void create()}>
              Créer le brouillon
            </button>
          </div>
        </section>
      )}
      <section className="panel flows-list" aria-labelledby="flows-list-title">
        <h3 id="flows-list-title">Règles par switch</h3>
        {grouped.length === 0 && (
          <p className="flows-empty">Aucune règle manuelle pour l’instant.</p>
        )}
        {grouped.map(({ sw, items }) => (
          <div key={sw.id}>
            <h4>{nameOf(sw.id)}</h4>
            <table>
              <thead>
                <tr>
                  <th>Priorité</th>
                  <th>Règle</th>
                  <th>État</th>
                  <th>Synchronisation</th>
                  {canEdit && <th>Actions</th>}
                </tr>
              </thead>
              <tbody>
                {items.map((f) => (
                  <tr key={f.id}>
                    <td>{f.priorite}</td>
                    <td>
                      <b>{f.nom}</b>
                      <br />
                      <small>{describeRule(f, machines)}</small>
                    </td>
                    <td>
                      <span className={`flows-badge etat-${f.etat}`}>{etatLabel[f.etat]}</span>
                    </td>
                    <td>
                      <span className={`flows-badge sync-${f.statut_sync}`}>
                        {syncLabel[f.statut_sync]}
                      </span>
                    </td>
                    {canEdit && (
                      <td className="flows-actions">
                        {f.etat === 'brouillon' && (
                          <button
                            className="secondary-button"
                            disabled={busy}
                            onClick={() => void apply(f)}
                          >
                            Appliquer
                          </button>
                        )}
                        {f.etat === 'applique' && f.statut_sync === 'ecart' && (
                          <button
                            className="secondary-button"
                            disabled={busy}
                            onClick={() => void reapply(f)}
                          >
                            Réappliquer
                          </button>
                        )}
                        <button
                          className="secondary-button"
                          disabled={busy}
                          onClick={() => void remove(f)}
                        >
                          {f.etat === 'brouillon' ? 'Supprimer' : 'Retirer'}
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </section>
    </div>
  );
}
