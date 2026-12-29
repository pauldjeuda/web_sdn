import type { Response, Router } from 'express';
import { z } from 'zod';
import { controllerClient, infraClient } from './integrations.js';
import { METRICS_RETENTION_HOURS, readLatestPorts, readPortSamples } from './monitoring.js';
import type { PortSnapshot } from './port-rates.js';

type Deps = {
  problem: (
    res: Response,
    status: number,
    code: string,
    detail: string,
    extra?: Record<string, unknown>,
  ) => Response;
  selectRows: <T extends object>(
    sql: string,
    replacements?: Record<string, unknown>,
  ) => Promise<T[]>;
};
type ObservedLink = {
  src?: { dpid?: string; port_no?: number };
  dst?: { dpid?: string; port_no?: number };
  state?: string;
};
type Bridge = {
  name: string;
  dpid: string;
  ports: Array<{ port_no: number; name: string; type?: string; state?: string; peer?: string }>;
};
type DbLink = {
  id: string;
  extremite_a_id: string;
  extremite_b_id: string;
  type?: string;
  debit_max_mbps?: number | null;
};
type DbSwitch = { id: string; nom: string; dpid: string };

export type LinkThroughput = {
  id: string;
  a_vers_b_bps: number;
  b_vers_a_bps: number;
  total_bps: number;
};

/** Débit mesuré de chaque lien : sens a→b = émission du port de a, sens b→a = réception du même port. `null` tant qu'aucune mesure n'existe. */
export function linkThroughputs(
  links: DbLink[],
  switches: DbSwitch[],
  observed: ObservedLink[],
  ports: PortSnapshot[] | null,
): Map<string, LinkThroughput | null> {
  const byId = new Map(switches.map((item) => [item.id, item]));
  const result = new Map<string, LinkThroughput | null>();
  for (const link of links) {
    const a = byId.get(link.extremite_a_id);
    const b = byId.get(link.extremite_b_id);
    const match = observed.find(
      (item) =>
        a &&
        b &&
        ((item.src?.dpid === a.dpid && item.dst?.dpid === b.dpid) ||
          (item.src?.dpid === b.dpid && item.dst?.dpid === a.dpid)),
    );
    const end = match?.src?.dpid === a?.dpid ? match?.src : match?.dst;
    const snapshot =
      ports && end
        ? ports.find((item) => item.dpid === end.dpid && item.port_no === end.port_no)
        : undefined;
    if (!snapshot) {
      result.set(link.id, null);
      continue;
    }
    result.set(link.id, {
      id: link.id,
      a_vers_b_bps: snapshot.tx_bps,
      b_vers_a_bps: snapshot.rx_bps,
      total_bps: snapshot.tx_bps + snapshot.rx_bps,
    });
  }
  return result;
}

const historyQuery = z.object({
  minutes: z.coerce
    .number()
    .int()
    .min(1)
    .max(METRICS_RETENTION_HOURS * 60)
    .default(60),
  dpid: z.string().regex(/^[0-9a-f]{16}$/),
  port_no: z.coerce.number().int().min(0).max(65_535),
});

export function registerMetricsRoutes(api: Router, { problem, selectRows }: Deps): void {
  api.get('/metrics/ports', async (_req, res) => {
    try {
      const [latest, inspect, switches, machines, links] = await Promise.all([
        readLatestPorts(),
        infraClient.request<{
          bridges: Bridge[];
          vms: Array<{ name: string; port?: string | null }>;
        }>('/inspect'),
        selectRows<DbSwitch>('SELECT id,nom,dpid FROM switches WHERE supprime_le IS NULL'),
        selectRows<{ id: string; nom: string; port_ovs: string | null }>(
          'SELECT id,nom,port_ovs FROM machines WHERE supprime_le IS NULL',
        ),
        selectRows<DbLink>(
          'SELECT id,extremite_a_id,extremite_b_id FROM liens WHERE supprime_le IS NULL',
        ),
      ]);
      const observed = await controllerClient
        .request<ObservedLink[]>('/links')
        .catch(() => [] as ObservedLink[]);
      const items = (latest?.ports ?? []).map((snapshot) => {
        const bridge = inspect.bridges.find((item) => item.dpid === snapshot.dpid);
        const port = bridge?.ports.find((item) => item.port_no === snapshot.port_no);
        const machine = machines.find((item) => item.port_ovs && item.port_ovs === port?.name);
        const sw = switches.find((item) => item.dpid === snapshot.dpid);
        const link = links.find((candidate) => {
          const a = switches.find((item) => item.id === candidate.extremite_a_id);
          const b = switches.find((item) => item.id === candidate.extremite_b_id);
          return observed.some(
            (o) =>
              ((o.src?.dpid === a?.dpid && o.dst?.dpid === b?.dpid) ||
                (o.src?.dpid === b?.dpid && o.dst?.dpid === a?.dpid)) &&
              [o.src, o.dst].some(
                (end) => end?.dpid === snapshot.dpid && end.port_no === snapshot.port_no,
              ),
          );
        });
        return {
          ...snapshot,
          switch_id: sw?.id ?? null,
          switch_nom: sw?.nom ?? bridge?.name ?? snapshot.dpid,
          port_nom: port?.name ?? `port ${snapshot.port_no}`,
          type: port?.type ?? 'inconnu',
          etat: port?.state ?? 'inconnu',
          cible: machine
            ? { type: 'machine', id: machine.id, nom: machine.nom }
            : link
              ? { type: 'lien', id: link.id, nom: 'lien inter-switchs' }
              : null,
        };
      });
      res.json({ collected_at: latest?.collected_at ?? null, items, total: items.length });
    } catch {
      res
        .status(503)
        .json({ code: 'ADAPTER_UNAVAILABLE', detail: 'Métriques par port indisponibles.' });
    }
  });
  api.get('/metrics/ports/history', async (req, res) => {
    const parsed = historyQuery.safeParse(req.query);
    if (!parsed.success)
      return problem(
        res,
        422,
        'VALIDATION_FAILED',
        'Précisez dpid (16 caractères hexadécimaux), port_no et une fenêtre de 1 à 1440 minutes.',
      );
    try {
      const samples = await readPortSamples(parsed.data.minutes);
      const items = samples.flatMap((sample) => {
        const port = sample.ports.find(
          (item) => item.dpid === parsed.data.dpid && item.port_no === parsed.data.port_no,
        );
        return port
          ? [{ collected_at: sample.collected_at, rx_bps: port.rx_bps, tx_bps: port.tx_bps }]
          : [];
      });
      res.json({
        dpid: parsed.data.dpid,
        port_no: parsed.data.port_no,
        items,
        total: items.length,
        retention_minutes: METRICS_RETENTION_HOURS * 60,
      });
    } catch {
      res
        .status(503)
        .json({ code: 'ADAPTER_UNAVAILABLE', detail: 'Historique par port indisponible.' });
    }
  });
  api.get('/metrics/links', async (_req, res) => {
    try {
      const [latest, switches, links, observed] = await Promise.all([
        readLatestPorts(),
        selectRows<DbSwitch>('SELECT id,nom,dpid FROM switches WHERE supprime_le IS NULL'),
        selectRows<DbLink & { type: string; debit_max_mbps: number | null }>(
          'SELECT id,type,extremite_a_id,extremite_b_id,debit_max_mbps FROM liens WHERE supprime_le IS NULL ORDER BY id',
        ),
        controllerClient.request<ObservedLink[]>('/links'),
      ]);
      const rates = linkThroughputs(links, switches, observed, latest?.ports ?? null);
      const name = new Map(switches.map((item) => [item.id, item.nom]));
      const items = links.map((link) => {
        const rate = rates.get(link.id) ?? null;
        return {
          id: link.id,
          a: name.get(link.extremite_a_id) ?? null,
          b: name.get(link.extremite_b_id) ?? null,
          debit_max_mbps: link.debit_max_mbps ?? null,
          mesure: rate !== null,
          a_vers_b_bps: rate?.a_vers_b_bps ?? null,
          b_vers_a_bps: rate?.b_vers_a_bps ?? null,
          total_bps: rate?.total_bps ?? null,
        };
      });
      res.json({ collected_at: latest?.collected_at ?? null, items, total: items.length });
    } catch {
      res
        .status(503)
        .json({ code: 'ADAPTER_UNAVAILABLE', detail: 'Métriques par lien indisponibles.' });
    }
  });
}
