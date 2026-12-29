import { describe, expect, it } from 'vitest';
import { linkRate, portRate, type PortSnapshot } from '../src/port-rates.js';

describe('CU2 débit par port', () => {
  it('calcule les bit/s dans chaque sens à partir de compteurs cumulés', () => {
    expect(
      portRate(
        { rx_bytes: 1000, tx_bytes: 500, at: 0 },
        { rx_bytes: 2000, tx_bytes: 1500, at: 10_000 },
      ),
    ).toEqual({ rx_bps: 800, tx_bps: 800 });
  });
  it('ne renvoie rien sans relevé précédent, sans temps écoulé ou si un compteur a reculé', () => {
    const now = { rx_bytes: 10, tx_bytes: 10, at: 1000 };
    expect(portRate(undefined, now)).toBeNull();
    expect(portRate({ ...now }, now)).toBeNull();
    expect(portRate({ rx_bytes: 50, tx_bytes: 0, at: 0 }, now)).toBeNull();
  });
  it('CU3 donne le débit d’un lien depuis le port d’extrémité, ou null sans mesure', () => {
    const ports: PortSnapshot[] = [
      {
        dpid: 'a',
        port_no: 1,
        rx_bps: 300,
        tx_bps: 700,
        rx_bytes: 0,
        tx_bytes: 0,
        rx_errors: 0,
        tx_errors: 0,
        rx_dropped: 0,
        tx_dropped: 0,
      },
    ];
    expect(linkRate(ports, { dpid: 'a', port_no: 1 })).toEqual({
      rx_bps: 300,
      tx_bps: 700,
      total_bps: 1000,
    });
    expect(linkRate(ports, { dpid: 'a', port_no: 2 })).toBeNull();
  });
});
