import { WebSocket, type RawData } from 'ws';

export type ConsoleTls = { ca: Buffer; cert: Buffer; key: Buffer };
export const consoleClientTlsOptions = (
  tls: ConsoleTls,
): Pick<ConsoleTls, 'ca' | 'cert' | 'key'> => ({ ca: tls.ca, cert: tls.cert, key: tls.key });

/**
 * Pont WebSocket entre le navigateur (noVNC) et la console VNC exposée par l'agent de l'hôte.
 * Les trames sont relayées telles quelles (binaire RFB) ; la fermeture d'un côté ferme l'autre.
 * NON VALIDÉ EN ENVIRONNEMENT RÉEL : l'agent réel n'existe qu'en phase 10 ; le pont est testé contre un faux amont.
 */
export function bridgeConsole(
  client: WebSocket,
  upstreamUrl: string,
  token: string,
  tls: ConsoleTls,
  onClose: () => void = () => undefined,
): WebSocket {
  const upstream = new WebSocket(upstreamUrl, {
    headers: { authorization: `Bearer ${token}` },
    ...consoleClientTlsOptions(tls),
    handshakeTimeout: 5000,
    maxPayload: 4 * 1024 * 1024,
  });
  const pending: Array<{ data: RawData; binary: boolean }> = [];
  client.on('message', (data, binary) => {
    if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary });
    else pending.push({ data, binary });
  });
  upstream.on('open', () => {
    for (const item of pending.splice(0)) upstream.send(item.data, { binary: item.binary });
  });
  upstream.on('message', (data, binary) => {
    if (client.readyState === WebSocket.OPEN) client.send(data, { binary });
  });
  let closed = false;
  const closeBoth = (code = 1000, reason = ''): void => {
    if (closed) return;
    closed = true;
    const safe = code === 1005 || code === 1006 || code < 1000 ? 1000 : code;
    if (client.readyState <= WebSocket.OPEN) client.close(safe, reason);
    if (upstream.readyState <= WebSocket.OPEN) upstream.close(safe, reason);
    onClose();
  };
  upstream.on('close', (code, reason) => closeBoth(code, reason.toString()));
  upstream.on('error', () => closeBoth(1011, 'Console indisponible'));
  client.on('close', (code) => closeBoth(code));
  client.on('error', () => closeBoth(1011));
  return upstream;
}
