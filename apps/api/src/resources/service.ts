import { randomUUID } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import { appendAudit } from '../audit.js';
import { config } from '../config.js';
import { sequelize } from '../db.js';
import { publishSdnEvent } from '../events.js';
import { byId, CATALOG, type Category } from './catalog.js';
import { HelperUnavailableError, RemoteHost } from './helper.js';
import { SimulatedHost, type CheckDetail, type ResourceHost } from './host.js';
import { buildPlan, requiredIds, type State } from './planner.js';

export type StepView = {
  id: string;
  nom: string;
  statut: 'en_attente' | 'en_cours' | 'succes' | 'echec' | 'bloque' | 'deja_ok';
  message: string | null;
};
export type TaskView = {
  id: string;
  type: 'installation' | 'redemarrage';
  statut: 'en_cours' | 'succes' | 'partiel' | 'echec';
  auteur: string;
  etapes: StepView[];
  journal: string[];
  cree_le: string;
  termine_le: string | null;
};
export type ResourceView = {
  id: string;
  nom: string;
  categorie: Category;
  description: string;
  requis: boolean;
  depend: string[];
  etat: State;
  details: CheckDetail[];
  manuel: string | null;
  installable: boolean;
  redemarrable: boolean;
};
export type Actor = { id: string | null; email: string };
const SYSTEM: Actor = { id: null, email: 'système' };
const JOURNAL_MAX = 400;

export class ResourceBusyError extends Error {}
export class ResourceNotFoundError extends Error {}

const host: ResourceHost =
  config.INFRA_MODE === 'real'
    ? new RemoteHost(config.HELPER_SOCKET)
    : new SimulatedHost(undefined, 300);
let running = false;

export async function listResources(): Promise<{
  mode: ResourceHost['name'];
  pret: boolean;
  items: ResourceView[];
}> {
  const items = await Promise.all(
    CATALOG.map(async (def): Promise<ResourceView> => {
      let etat: State;
      let details: CheckDetail[];
      try {
        const outcome = await host.check(def);
        details = outcome.details;
        etat = outcome.ok ? 'ok' : def.installer.length ? 'absent' : 'bloque';
      } catch (error) {
        etat = 'indisponible';
        details = [
          {
            verification: 'Service privilégié',
            ok: false,
            message:
              error instanceof HelperUnavailableError ? error.message : 'Vérification impossible.',
          },
        ];
      }
      return {
        id: def.id,
        nom: def.nom,
        categorie: def.categorie,
        description: def.description,
        requis: def.requis,
        depend: [...def.depend],
        etat,
        details,
        manuel: etat === 'bloque' ? (def.manuel ?? null) : null,
        installable: def.installer.length > 0,
        redemarrable: def.unite !== undefined,
      };
    }),
  );
  return {
    mode: host.name,
    pret: items.every((item) => !item.requis || item.etat === 'ok'),
    items,
  };
}

type TaskRow = Omit<TaskView, 'etapes' | 'journal' | 'cree_le' | 'termine_le'> & {
  etapes: StepView[] | string;
  journal: string[] | string;
  cree_le: Date | string;
  termine_le: Date | string | null;
};
const json = <T>(value: T | string): T =>
  typeof value === 'string' ? (JSON.parse(value) as T) : value;
const iso = (value: Date | string): string =>
  new Date(value instanceof Date ? value : `${value.replace(' ', 'T')}Z`).toISOString();

export async function lastTask(): Promise<TaskView | null> {
  const [row] = await sequelize.query<TaskRow>(
    'SELECT * FROM taches_ressources ORDER BY cree_le DESC LIMIT 1',
    { type: QueryTypes.SELECT },
  );
  return row
    ? {
        ...row,
        etapes: json(row.etapes),
        journal: json(row.journal),
        cree_le: iso(row.cree_le),
        termine_le: row.termine_le === null ? null : iso(row.termine_le),
      }
    : null;
}

async function save(task: TaskView): Promise<void> {
  await sequelize.query(
    'UPDATE taches_ressources SET statut=:statut, etapes=:etapes, journal=:journal, termine_le=IF(:fini, NOW(3), NULL) WHERE id=:id',
    {
      replacements: {
        id: task.id,
        statut: task.statut,
        etapes: JSON.stringify(task.etapes),
        journal: JSON.stringify(task.journal),
        fini: task.statut === 'en_cours' ? 0 : 1,
      },
    },
  );
  await publishSdnEvent({
    type: 'resources.updated',
    minimum_role: 'administrateur',
    data: { id: task.id, statut: task.statut },
  });
}

async function open(type: TaskView['type'], etapes: StepView[], actor: Actor): Promise<TaskView> {
  const task: TaskView = {
    id: randomUUID(),
    type,
    statut: 'en_cours',
    auteur: actor.email,
    etapes,
    journal: [],
    cree_le: new Date().toISOString(),
    termine_le: null,
  };
  await sequelize.query(
    'INSERT INTO taches_ressources (id,type,statut,auteur,etapes,journal,cree_le) VALUES (:id,:type,:statut,:auteur,:etapes,:journal,NOW(3))',
    { replacements: { ...task, etapes: JSON.stringify(etapes), journal: '[]' } },
  );
  await appendAudit({
    authorId: actor.id,
    authorEmail: actor.email,
    action: `resource.${type}`,
    targetType: 'ressource',
    targetId: task.id,
    after: { ressources: etapes.map((item) => item.id) },
  });
  return task;
}

/** Exécute les étapes une par une ; une étape dont une dépendance a échoué n'est pas tentée. */
async function execute(
  task: TaskView,
  actor: Actor,
  action: (id: string, log: (line: string) => void) => Promise<void>,
): Promise<void> {
  const log = (line: string): void => {
    task.journal.push(line);
    if (task.journal.length > JOURNAL_MAX)
      task.journal.splice(0, task.journal.length - JOURNAL_MAX);
  };
  const failed = new Set<string>();
  for (const step of task.etapes) {
    if (step.statut !== 'en_attente') continue;
    const parent = byId(step.id)?.depend.find((dep) => failed.has(dep));
    if (parent) {
      step.statut = 'bloque';
      step.message = `Non tenté : « ${byId(parent)?.nom ?? parent} » a échoué.`;
      failed.add(step.id);
      continue;
    }
    step.statut = 'en_cours';
    log(`— ${step.nom}`);
    await save(task);
    // Le journal est enregistré pendant l'étape : un téléchargement peut durer plusieurs minutes.
    const timer = setInterval(() => {
      void save(task).catch(() => undefined);
    }, 2000);
    try {
      await action(step.id, log);
      step.statut = 'succes';
    } catch (error) {
      step.statut = 'echec';
      step.message = error instanceof Error ? error.message : 'Erreur inconnue';
      log(`ÉCHEC : ${step.message}`);
      failed.add(step.id);
    } finally {
      clearInterval(timer);
    }
  }
  const bad = task.etapes.filter(
    (item) => item.statut === 'echec' || item.statut === 'bloque',
  ).length;
  task.statut =
    bad === 0
      ? 'succes'
      : task.etapes.some((item) => item.statut === 'succes' || item.statut === 'deja_ok')
        ? 'partiel'
        : 'echec';
  await save(task);
  await appendAudit({
    authorId: actor.id,
    authorEmail: actor.email,
    action: `resource.${task.type}_terminee`,
    targetType: 'ressource',
    targetId: task.id,
    result: bad === 0 ? 'succes' : 'echec',
    after: { etapes: task.etapes.map(({ id, statut }) => ({ id, statut })) },
  });
}

/** Lance l'action en arrière-plan ; une seule à la fois. */
async function launch(
  type: TaskView['type'],
  prepare: () => Promise<StepView[]>,
  actor: Actor,
  action: (id: string, log: (line: string) => void) => Promise<void>,
): Promise<TaskView> {
  if (running) throw new ResourceBusyError('Une installation est déjà en cours.');
  running = true;
  let task: TaskView;
  try {
    task = await open(type, await prepare(), actor);
  } catch (error) {
    running = false;
    throw error;
  }
  const initial = structuredClone(task);
  void execute(task, actor, action)
    .catch((error: unknown) =>
      process.stderr.write(
        `Tâche de ressources interrompue : ${error instanceof Error ? error.message : 'erreur'}\n`,
      ),
    )
    .finally(() => {
      running = false;
    });
  return initial;
}

const PLAN_STATUS = { installer: 'en_attente', deja_ok: 'deja_ok', bloque: 'bloque' } as const;
export async function installResources(
  ids: readonly string[] | undefined,
  actor: Actor,
): Promise<TaskView> {
  const targets = ids?.length ? ids : requiredIds();
  const unknown = targets.find((id) => !byId(id));
  if (unknown) throw new ResourceNotFoundError(unknown);
  return launch(
    'installation',
    async () => {
      const states = new Map((await listResources()).items.map((item) => [item.id, item.etat]));
      return buildPlan(targets, states).map((item) => ({
        id: item.id,
        nom: byId(item.id)?.nom ?? item.id,
        statut: PLAN_STATUS[item.action],
        message: item.raison ?? null,
      }));
    },
    actor,
    async (id, log) => {
      const def = byId(id);
      if (def) await host.install(def, log);
    },
  );
}

export async function restartResource(id: string, actor: Actor): Promise<TaskView> {
  const def = byId(id);
  const unit = def?.unite;
  if (!def || !unit) throw new ResourceNotFoundError(id);
  return launch(
    'redemarrage',
    async () => [{ id, nom: def.nom, statut: 'en_attente', message: null }],
    actor,
    (_id, log) => host.restart(unit, log),
  );
}

/** Au démarrage : clôt une tâche interrompue puis, si l'installation l'a demandé, met en place les ressources manquantes sans intervention. */
export async function prepareOnStart(): Promise<void> {
  await sequelize.query(
    "UPDATE taches_ressources SET statut='echec', termine_le=NOW(3) WHERE statut='en_cours'",
  );
  if (config.RESOURCES_AUTO_PREPARE !== 'true') return;
  const { items } = await listResources();
  if (items.some((item) => item.requis && item.etat === 'absent'))
    await installResources(undefined, SYSTEM);
}
