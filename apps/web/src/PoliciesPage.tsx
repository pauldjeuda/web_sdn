import { useCallback, useEffect, useState } from 'react';
import './flows.css';
import { api, send } from './http';

type Role = 'observateur' | 'operateur' | 'administrateur';
type Machine = { id: string; nom: string; ip: string };
type Template = { code: string; nom: string; description: string };
type Conflict = { code: string; rules: string[] };
type Impact = { src: string; dst: string; avant: boolean; apres: boolean };
type Preview = {
  impact: Impact[];
  violations: Conflict[];
  avertissements: Conflict[];
  requires_acknowledgement: boolean;
  meters: Array<{ rate_kbps: number }>;
};
type Instance = {
  instance_id: string;
  code: string;
  machine_ids: string[];
  regles: number;
  meters: Array<{ rate_kbps: number }>;
  parametres: Record<string, unknown>;
};
type FwRule = {
  sens: 'entrant' | 'sortant';
  protocole: 'tcp' | 'udp' | 'icmp' | 'tous';
  port: string;
  distant_cidr: string;
  action: 'autoriser' | 'bloquer';
};
const conflictText: Record<string, string> = {
  RULE_PROTECTED_MANAGEMENT:
    'Cette règle pourrait couper l’accès de gestion (ports ou réseau protégés).',
  RULE_DUPLICATE: 'Une règle identique est déjà appliquée.',
  RULE_CONTRADICTION: 'Cette règle contredit une règle appliquée de même priorité.',
  RULE_SHADOWED: 'Une règle plus prioritaire masque en partie celle-ci.',
  RULE_SHADOWS:
    'Cette règle masque en partie une règle moins prioritaire (par exemple une autre limitation de débit).',
  VALIDATION_FAILED: 'La règle est incohérente.',
};
const emptyRule = (): FwRule => ({
  sens: 'entrant',
  protocole: 'tcp',
  port: '',
  distant_cidr: '',
  action: 'autoriser',
});
const applyLabel: Record<string, string> = {
  isolation: 'Appliquer l’isolation',
  pare_feu_simple: 'Appliquer le pare-feu',
  limitation_debit: 'Appliquer la limitation',
};

export function PoliciesPage({
  machines,
  role,
}: {
  machines: Machine[];
  role: Role;
}): React.JSX.Element {
  const canEdit = role !== 'observateur';
  const [templates, setTemplates] = useState<Template[]>([]);
  const [code, setCode] = useState('isolation');
  const [instances, setInstances] = useState<Instance[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [mode, setMode] = useState<'totale' | 'groupe'>('totale');
  const [machine, setMachine] = useState('');
  const [defaut, setDefaut] = useState<'autoriser' | 'bloquer'>('autoriser');
  const [rules, setRules] = useState<FwRule[]>([]);
  const [rate, setRate] = useState('1000');
  const [sens, setSens] = useState<'entrant' | 'sortant' | 'les_deux'>('les_deux');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const nameOf = (id: string): string => machines.find((m) => m.id === id)?.nom ?? id.slice(0, 8);

  const load = useCallback(async () => {
    const [catalog, applied] = await Promise.all([
      api<{ items: Template[] }>('/policies/templates'),
      api<{ items: Instance[] }>('/policies/instances'),
    ]);
    setTemplates(catalog.items);
    setInstances(applied.items);
  }, []);
  useEffect(() => {
    void load().catch(() =>
      setMessage({ kind: 'error', text: 'Impossible de charger les modèles.' }),
    );
  }, [load]);
  // Les machines choisies doivent exister dans la topologie courante (rechargée après le premier affichage).
  useEffect(() => {
    if (machines[0] && !machines.some((m) => m.id === machine)) setMachine(machines[0].id);
    setSelected((current) => current.filter((id) => machines.some((m) => m.id === id)));
  }, [machine, machines]);

  const body = (): Record<string, unknown> => {
    if (code === 'isolation') return { code, parametres: { machines: selected, mode } };
    if (code === 'pare_feu_simple')
      return {
        code,
        parametres: {
          machine,
          politique_defaut: defaut,
          regles: rules.map((r) => ({
            sens: r.sens,
            protocole: r.protocole,
            action: r.action,
            ...(r.port ? { port: Number(r.port) } : {}),
            ...(r.distant_cidr ? { distant_cidr: r.distant_cidr } : {}),
          })),
        },
      };
    return { code, parametres: { machine, debit_max_kbps: Number(rate), sens } };
  };
  const reset = (): void => {
    setPreview(null);
    setAck(false);
  };
  const track = async (operationId: string): Promise<string> => {
    for (let attempt = 0; attempt < 80; attempt += 1) {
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
  };
  async function run(
    action: () => Promise<{ operation_id?: string }>,
    success: string,
  ): Promise<void> {
    setBusy(true);
    setMessage(null);
    try {
      const result = await action();
      const outcome = result.operation_id ? await track(result.operation_id) : 'ok';
      setMessage(
        outcome === 'ok'
          ? { kind: 'ok', text: success }
          : { kind: 'error', text: `L’opération n’a pas abouti (${outcome}).` },
      );
      reset();
    } catch (error) {
      setMessage({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Opération impossible.',
      });
    } finally {
      setBusy(false);
      await load().catch(() => undefined);
    }
  }
  const prepare = async (): Promise<void> => {
    setBusy(true);
    setMessage(null);
    setAck(false);
    try {
      setPreview(await send<Preview>('POST', '/policies/preview', body()));
    } catch (error) {
      setPreview(null);
      setMessage({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Aperçu indisponible.',
      });
    } finally {
      setBusy(false);
    }
  };
  const apply = (): Promise<void> =>
    run(
      () => send('POST', '/policies/apply', { ...body(), acknowledgeWarnings: ack }),
      'Modèle appliqué.',
    );
  const remove = (item: Instance): Promise<void> =>
    run(() => send('DELETE', `/policies/instances/${item.instance_id}`), 'Modèle retiré.');
  const updateRule = (index: number, patch: Partial<FwRule>): void => {
    setRules(rules.map((r, i) => (i === index ? { ...r, ...patch } : r)));
    reset();
  };
  const valid =
    code === 'isolation'
      ? selected.length > 0
      : code === 'limitation_debit'
        ? Number(rate) >= 64 && Number(rate) <= 1_000_000 && !!machine
        : !!machine;
  const canApply =
    !!preview &&
    preview.violations.length === 0 &&
    (!preview.requires_acknowledgement || ack) &&
    !busy;
  const describe = (item: Instance): string => {
    const names = item.machine_ids.map(nameOf).join(', ');
    if (item.code === 'limitation_debit')
      return `${names} · ${item.meters[0]?.rate_kbps ?? '?'} kbit/s`;
    if (item.code === 'isolation')
      return `${names} · ${(item.parametres.mode as string) === 'groupe' ? 'isolation de groupe' : 'isolation totale'}`;
    return `${names} · défaut : ${String(item.parametres.politique_defaut ?? 'autoriser')}`;
  };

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
      <section className="panel flows-form" aria-labelledby="policies-title">
        <h3 id="policies-title">Modèles de politiques</h3>
        <div className="policy-tabs" role="tablist">
          {templates.map((t) => (
            <button
              key={t.code}
              role="tab"
              aria-selected={t.code === code}
              className={t.code === code ? 'primary-button' : 'secondary-button'}
              onClick={() => {
                setCode(t.code);
                reset();
              }}
            >
              {t.nom}
            </button>
          ))}
        </div>
        <p>{templates.find((t) => t.code === code)?.description}</p>
        {canEdit ? (
          <>
            {code === 'isolation' && (
              <div className="flows-steps">
                <fieldset>
                  <legend>Qui</legend>
                  <label>
                    Machine à isoler
                    <select
                      multiple
                      size={5}
                      value={selected}
                      onChange={(e) => {
                        setSelected([...e.target.selectedOptions].map((o) => o.value));
                        reset();
                      }}
                    >
                      {machines.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.nom} · {m.ip}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Mode
                    <select
                      value={mode}
                      onChange={(e) => {
                        setMode(e.target.value as 'totale' | 'groupe');
                        reset();
                      }}
                    >
                      <option value="totale">Isolation totale</option>
                      <option value="groupe">
                        Groupe : les machines choisies se parlent entre elles
                      </option>
                    </select>
                  </label>
                </fieldset>
              </div>
            )}
            {code !== 'isolation' && (
              <div className="flows-steps">
                <fieldset>
                  <legend>Machine</legend>
                  <label>
                    Machine ciblée
                    <select
                      value={machine}
                      onChange={(e) => {
                        setMachine(e.target.value);
                        reset();
                      }}
                    >
                      {machines.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.nom} · {m.ip}
                        </option>
                      ))}
                    </select>
                  </label>
                  {code === 'pare_feu_simple' && (
                    <label>
                      Politique par défaut
                      <select
                        value={defaut}
                        onChange={(e) => {
                          setDefaut(e.target.value as 'autoriser' | 'bloquer');
                          reset();
                        }}
                      >
                        <option value="autoriser">Tout autoriser sauf exceptions</option>
                        <option value="bloquer">Tout bloquer sauf exceptions</option>
                      </select>
                    </label>
                  )}
                  {code === 'limitation_debit' && (
                    <>
                      <label>
                        Débit maximal (kbit/s)
                        <input
                          type="number"
                          min={64}
                          max={1000000}
                          value={rate}
                          onChange={(e) => {
                            setRate(e.target.value);
                            reset();
                          }}
                        />
                      </label>
                      <label>
                        Sens
                        <select
                          value={sens}
                          onChange={(e) => {
                            setSens(e.target.value as typeof sens);
                            reset();
                          }}
                        >
                          <option value="les_deux">Entrant et sortant</option>
                          <option value="entrant">Entrant</option>
                          <option value="sortant">Sortant</option>
                        </select>
                      </label>
                    </>
                  )}
                </fieldset>
              </div>
            )}
            {code === 'pare_feu_simple' && (
              <fieldset className="flows-rules">
                <legend>Exceptions</legend>
                {rules.map((r, i) => (
                  <div key={i} className="flows-rule-row">
                    <select
                      aria-label={`Sens ${i + 1}`}
                      value={r.sens}
                      onChange={(e) => updateRule(i, { sens: e.target.value as FwRule['sens'] })}
                    >
                      <option value="entrant">Entrant</option>
                      <option value="sortant">Sortant</option>
                    </select>
                    <select
                      aria-label={`Protocole ${i + 1}`}
                      value={r.protocole}
                      onChange={(e) =>
                        updateRule(i, {
                          protocole: e.target.value as FwRule['protocole'],
                          port: '',
                        })
                      }
                    >
                      <option value="tcp">TCP</option>
                      <option value="udp">UDP</option>
                      <option value="icmp">ICMP</option>
                      <option value="tous">Tous</option>
                    </select>
                    <input
                      aria-label={`Port ${i + 1}`}
                      type="number"
                      min={1}
                      max={65535}
                      placeholder="port"
                      disabled={r.protocole !== 'tcp' && r.protocole !== 'udp'}
                      value={r.port}
                      onChange={(e) => updateRule(i, { port: e.target.value })}
                    />
                    <input
                      aria-label={`Réseau distant ${i + 1}`}
                      placeholder="réseau distant (CIDR)"
                      value={r.distant_cidr}
                      onChange={(e) => updateRule(i, { distant_cidr: e.target.value })}
                    />
                    <select
                      aria-label={`Action ${i + 1}`}
                      value={r.action}
                      onChange={(e) =>
                        updateRule(i, { action: e.target.value as FwRule['action'] })
                      }
                    >
                      <option value="autoriser">Autoriser</option>
                      <option value="bloquer">Bloquer</option>
                    </select>
                    <button
                      className="secondary-button"
                      onClick={() => {
                        setRules(rules.filter((_, j) => j !== i));
                        reset();
                      }}
                    >
                      Retirer
                    </button>
                  </div>
                ))}
                <button
                  className="secondary-button"
                  disabled={rules.length >= 20}
                  onClick={() => {
                    setRules([...rules, emptyRule()]);
                    reset();
                  }}
                >
                  Ajouter une exception
                </button>
              </fieldset>
            )}
            <div className="flows-preview">
              <button
                className="secondary-button"
                disabled={!valid || busy}
                onClick={() => void prepare()}
              >
                {busy ? 'Calcul…' : 'Prévisualiser'}
              </button>
            </div>
          </>
        ) : (
          <p>Action réservée aux opérateurs.</p>
        )}
      </section>
      {preview && (
        <section className="panel flows-form policy-preview" aria-live="polite">
          <h3>{preview.impact.length} relations réseau modifiées</h3>
          <ul className="flows-impact impact-list">
            {preview.impact.length === 0 ? (
              <li>Aucune communication entre machines ne change.</li>
            ) : (
              preview.impact.slice(0, 20).map((i) => (
                <li key={`${i.src}-${i.dst}`}>
                  {nameOf(i.src)} → {nameOf(i.dst)} : {i.avant ? 'autorisé' : 'bloqué'} ⇒{' '}
                  <b>{i.apres ? 'autorisé' : 'bloqué'}</b>
                </li>
              ))
            )}
          </ul>
          {preview.meters.length > 0 && (
            <p>Meter OpenFlow : {preview.meters.map((m) => `${m.rate_kbps} kbit/s`).join(', ')}.</p>
          )}
          {preview.violations.map((v, i) => (
            <p key={`v${i}`} className="flows-message error" role="alert">
              ⛔ {conflictText[v.code] ?? v.code} ({v.rules[0]})
            </p>
          ))}
          {preview.avertissements.map((v, i) => (
            <p key={`w${i}`} className="flows-message warn">
              ⚠ {conflictText[v.code] ?? v.code} ({v.rules[0]})
            </p>
          ))}
          {preview.requires_acknowledgement && (
            <label className="flows-ack">
              <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />{' '}
              J’ai pris connaissance des avertissements
            </label>
          )}
          <button className="primary-button" disabled={!canApply} onClick={() => void apply()}>
            {busy ? 'Envoi…' : applyLabel[code]}
          </button>
        </section>
      )}
      <section className="panel flows-list" aria-labelledby="policies-applied">
        <h3 id="policies-applied">Modèles appliqués</h3>
        {instances.length === 0 ? (
          <p className="flows-empty">Aucun modèle appliqué.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Modèle</th>
                <th>Cible</th>
                <th>Règles</th>
                {canEdit && <th>Action</th>}
              </tr>
            </thead>
            <tbody>
              {instances.map((item) => (
                <tr key={item.instance_id}>
                  <td>{templates.find((t) => t.code === item.code)?.nom ?? item.code}</td>
                  <td>{describe(item)}</td>
                  <td>{item.regles}</td>
                  {canEdit && (
                    <td>
                      <button
                        className="secondary-button"
                        disabled={busy}
                        onClick={() => void remove(item)}
                      >
                        Retirer
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
