import { admin, sql } from './harness.js';

/**
 * Les tests d'intégration créent des machines (quota de 20 par hôte). Pour qu'une base réutilisée ne sature pas,
 * on supprime en fin de campagne, par l'API (opération compensable), toutes les machines créées pendant la campagne.
 */
let start = '';

export async function setup(): Promise<void> {
  const [row] = await sql<{ now: string }>(
    "SELECT DATE_FORMAT(NOW(3) - INTERVAL 1 SECOND, '%Y-%m-%d %H:%i:%s.%f') AS now",
  );
  start = row?.now ?? '';
}

export async function teardown(): Promise<void> {
  try {
    const rows = await sql<{ id: string }>(
      'SELECT id FROM machines WHERE supprime_le IS NULL AND cree_le >= ?',
      [start],
    );
    if (!start || !rows.length) return;
    const client = await admin();
    for (const row of rows) {
      await client.post(`/topology/machines/${row.id}/stop`, {}).catch(() => undefined);
      await client.request('DELETE', `/topology/machines/${row.id}`).catch(() => undefined);
    }
    await new Promise((resolve) => setTimeout(resolve, 3000));
  } catch {
    /* le nettoyage est un confort : il ne doit jamais faire échouer la campagne */
  }
}
