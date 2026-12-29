/** Calcul des débits par port à partir de compteurs cumulés (octets). Pur, testé en unitaire. */
export type PortCounters = { rx_bytes: number; tx_bytes: number; at: number };
export type PortRate = { rx_bps: number; tx_bps: number };

/** Débit en bit/s entre deux relevés ; `null` si le compteur a reculé (redémarrage) ou si le temps n'a pas avancé. */
export function portRate(
  previous: PortCounters | undefined,
  current: PortCounters,
): PortRate | null {
  if (!previous || current.at <= previous.at) return null;
  if (current.rx_bytes < previous.rx_bytes || current.tx_bytes < previous.tx_bytes) return null;
  const seconds = (current.at - previous.at) / 1000;
  return {
    rx_bps: Math.round(((current.rx_bytes - previous.rx_bytes) * 8) / seconds),
    tx_bps: Math.round(((current.tx_bytes - previous.tx_bytes) * 8) / seconds),
  };
}

export type PortSnapshot = {
  dpid: string;
  port_no: number;
  rx_bps: number;
  tx_bps: number;
  rx_bytes: number;
  tx_bytes: number;
  rx_errors: number;
  tx_errors: number;
  rx_dropped: number;
  tx_dropped: number;
};
export type PortSample = { collected_at: string; ports: PortSnapshot[] };

/** Débit d'un lien : somme des deux sens mesurés sur le port amont ; `null` tant que le port n'a pas deux relevés. */
export function linkRate(
  ports: PortSnapshot[],
  end: { dpid: string; port_no: number },
): { rx_bps: number; tx_bps: number; total_bps: number } | null {
  const port = ports.find((item) => item.dpid === end.dpid && item.port_no === end.port_no);
  return port
    ? { rx_bps: port.rx_bps, tx_bps: port.tx_bps, total_bps: port.rx_bps + port.tx_bps }
    : null;
}
