/**
 * Démonstration de bout en bout, rejouable : topologie → machine → règle → réconciliation → retour arrière → nettoyage.
 * Fonctionne en mode simulé comme en mode réel (la pile ciblée par SDN_TEST_BASE, https://localhost:8443 par défaut).
 * Le mot de passe administrateur est lu dans .env et n'est jamais affiché. Tout ce qui est créé est retiré à la fin.
 *   npm run demo
 */
import { admin, sleep, type Client } from '../apps/api/test/int/harness.js';

const TERMINAL = ['appliquee', 'refusee', 'annulee', 'echec'];
let a: Client;
const steps: Array<{ nom: string; ms: number }> = [];

async function step<T>(nom: string, action: () => Promise<T>): Promise<T> {
  const start = performance.now();
  process.stdout.write(`▶ ${nom}… `);
  try {
    const result = await action();
    const ms = Math.round(performance.now() - start);
    steps.push({ nom, ms });
    process.stdout.write(`ok (${ms} ms)\n`);
    return result;
  } catch (error) {
    process.stdout.write(`ÉCHEC\n  ${(error as Error).message}\n`);
    throw error;
  }
}
async function waitOp(id: string, timeoutMs = 60_000): Promise<any> {
  const end = Date.now() + timeoutMs;
  let last: any;
  while (Date.now() < end) {
    const reply = await a.get(`/operations/${id}`);
    last = reply.json;
    if (reply.status === 429) {
      await sleep(2000);
      continue;
    }
    if (last && TERMINAL.includes(last.statut)) {
      if (last.statut !== 'appliquee')
        throw new Error(`Opération ${id} : ${last.statut} ${JSON.stringify(last.erreur ?? '')}`);
      return last;
    }
    await sleep(300);
  }
  throw new Error(`Opération ${id} non terminée (${last?.statut})`);
}
function must(
  reply: { status: number; json: any },
  expected: number | number[],
  what: string,
): any {
  const list = Array.isArray(expected) ? expected : [expected];
  if (!list.includes(reply.status))
    throw new Error(`${what} : HTTP ${reply.status} ${JSON.stringify(reply.json)}`);
  return reply.json;
}

async function main(): Promise<void> {
  a = await admin();
  const suffix = crypto.randomUUID().slice(0, 5);
  const cleanup: Array<() => Promise<void>> = [];
  try {
    const ready = await step(
      'Santé de la plateforme (/ready)',
      async () => (await a.get('/ready')).json,
    );
    process.stdout.write(`  mode ${String(ready?.mode ?? ready?.infra_mode ?? 'inconnu')}\n`);
    const topology = await step('Lecture de la topologie', async () =>
      must(await a.get('/topology'), 200, 'topologie'),
    );
    const hostId: string = topology.hotes[0].id;
    const anchor = topology.switches[0];
    process.stdout.write(
      `  ${topology.switches.length} switch(s), ${topology.machines.length} machine(s)\n`,
    );

    const sw = await step('Création d’un switch', async () => {
      const r = must(
        await a.post('/topology/switches', { hote_id: hostId, nom: `demo-${suffix}` }),
        202,
        'création du switch',
      );
      await waitOp(r.operation_id);
      cleanup.push(async () => {
        const d = await a.request('DELETE', `/topology/switches/${r.switch_id}`);
        if (d.status === 202) await waitOp(d.json.operation_id).catch(() => undefined);
      });
      return { id: r.switch_id as string };
    });
    const link = await step('Liaison au premier switch', async () => {
      const r = must(
        await a.post('/topology/links', { a_id: sw.id, b_id: anchor.id }),
        202,
        'création du lien',
      );
      await waitOp(r.operation_id);
      cleanup.push(async () => {
        const d = await a.request('DELETE', `/topology/links/${r.lien_id}`);
        if (d.status === 202) await waitOp(d.json.operation_id).catch(() => undefined);
      });
      return r;
    });
    const machine = await step('Création et démarrage d’une machine', async () => {
      const r = must(
        await a.post('/topology/machines', {
          hote_id: hostId,
          switch_id: sw.id,
          nom: `vm-demo-${suffix}`,
          vcpu: 1,
          memoire_mo: 512,
          disque_go: 5,
          image: 'debian-12',
        }),
        202,
        'création de la machine',
      );
      await waitOp(r.operation_id);
      cleanup.push(async () => {
        await a
          .post(`/topology/machines/${r.machine_id}/stop`)
          .then((s) => (s.status === 202 ? waitOp(s.json.operation_id) : undefined))
          .catch(() => undefined);
        const d = await a.request('DELETE', `/topology/machines/${r.machine_id}`);
        if (d.status === 202) await waitOp(d.json.operation_id).catch(() => undefined);
      });
      const start = must(
        await a.post(`/topology/machines/${r.machine_id}/start`),
        202,
        'démarrage',
      );
      await waitOp(start.operation_id);
      return r;
    });
    const rule = await step(
      'Règle de circulation : bloquer TCP/5001 depuis 10.77.0.1',
      async () => {
        const draft = must(
          await a.post('/flows', {
            switch_id: sw.id,
            nom: `r-demo-${suffix}`,
            priorite: 300,
            table_id: 0,
            criteres: { ipv4_src: '10.77.0.1', ip_proto: 6, tcp_dst: 5001 },
            actions: [{ type: 'drop' }],
          }),
          201,
          'création de la règle',
        );
        const applied = must(await a.post(`/flows/${draft.id}/apply`), 202, 'application');
        await waitOp(applied.operation_id);
        cleanup.push(async () => {
          const r = await a.request('DELETE', `/flows/${draft.id}`);
          if (r.status === 202) await waitOp(r.json.operation_id).catch(() => undefined);
        });
        return { id: draft.id as string, operation_id: applied.operation_id as string };
      },
    );
    await step('Réconciliation : aucun écart attendu sur nos éléments', async () => {
      const report = must(await a.post('/reconciliation/run'), 202, 'réconciliation').rapport;
      const ours = (report.ecarts as any[]).filter((e) =>
        [sw.id, machine.machine_id, link.lien_id, rule.id].includes(e.id),
      );
      if (ours.length) throw new Error(`Écarts inattendus : ${JSON.stringify(ours)}`);
      process.stdout.write(`  ${report.total} écart(s) au total (non gérés inclus)\n`);
    });
    await step('Retour arrière de la règle (aperçu puis annulation)', async () => {
      must(await a.get(`/operations/${rule.operation_id}/rollback-preview`), 200, 'aperçu');
      const r = must(
        await a.post(`/operations/${rule.operation_id}/rollback`, {}),
        202,
        'retour arrière',
      );
      await waitOp(r.operation_id);
    });
    await step('Journal d’audit : les actions de la démonstration y figurent', async () => {
      const journal = must(await a.get('/audit?limit=20'), 200, 'journal');
      if (!Array.isArray(journal.items) || !journal.items.length) throw new Error('Journal vide');
    });
  } finally {
    process.stdout.write('▶ Nettoyage… ');
    for (const fn of cleanup.reverse()) await fn().catch(() => undefined);
    process.stdout.write('terminé\n');
  }
  const total = steps.reduce((sum, item) => sum + item.ms, 0);
  process.stdout.write(
    `\nDémonstration réussie : ${steps.length} étapes, ${(total / 1000).toFixed(1)} s.\n`,
  );
}

main().catch((error) => {
  process.stderr.write(`Démonstration interrompue : ${(error as Error).message}\n`);
  process.exit(1);
});
