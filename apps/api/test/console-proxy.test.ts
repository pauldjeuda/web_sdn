import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { bridgeConsole, consoleClientTlsOptions } from '../src/console-proxy.js';

const open: WebSocketServer[] = [];
afterEach(() => {
  for (const s of open.splice(0)) s.close();
});
const listen = (): Promise<WebSocketServer> =>
  new Promise((resolve) => {
    const s = new WebSocketServer({ port: 0, host: '127.0.0.1' }, () => {
      open.push(s);
      resolve(s);
    });
  });
const portOf = (s: WebSocketServer): number => (s.address() as { port: number }).port;

describe('pont de console VNC (CU4)', () => {
  it('transmet les trois éléments du certificat client à la connexion amont', () => {
    const tls = { ca: Buffer.from('ca'), cert: Buffer.from('cert'), key: Buffer.from('key') };
    expect(consoleClientTlsOptions(tls)).toEqual(tls);
  });
  it('relaie les trames binaires dans les deux sens, authentifie l’amont et propage la fermeture', async () => {
    const upstreamServer = await listen();
    const received: Buffer[] = [];
    let auth = '';
    upstreamServer.on('connection', (socket, request) => {
      auth = String(request.headers.authorization);
      socket.on('message', (data) => {
        received.push(Buffer.from(data as Buffer));
        socket.send(Buffer.from([9, 9]));
      });
    });
    const front = await listen();
    front.on('connection', (socket) => {
      bridgeConsole(
        socket,
        `ws://127.0.0.1:${portOf(upstreamServer)}/vms/vm1/console`,
        'jeton-test',
        { ca: Buffer.alloc(0), cert: Buffer.alloc(0), key: Buffer.alloc(0) },
      );
    });
    const browser = new WebSocket(`ws://127.0.0.1:${portOf(front)}`);
    const reply = await new Promise<Buffer>((resolve) => {
      browser.on('open', () => browser.send(Buffer.from([1, 2, 3])));
      browser.on('message', (data) => resolve(Buffer.from(data as Buffer)));
    });
    expect([...reply]).toEqual([9, 9]);
    expect([...received[0]!]).toEqual([1, 2, 3]);
    expect(auth).toBe('Bearer jeton-test');
    const closed = new Promise<void>((resolve) => browser.on('close', () => resolve()));
    for (const client of upstreamServer.clients) client.close(1000);
    await closed;
  });
  it('ferme la session du navigateur si la console est injoignable', async () => {
    const front = await listen();
    front.on('connection', (socket) => {
      bridgeConsole(socket, 'ws://127.0.0.1:1/vms/vm1/console', 't', {
        ca: Buffer.alloc(0),
        cert: Buffer.alloc(0),
        key: Buffer.alloc(0),
      });
    });
    const browser = new WebSocket(`ws://127.0.0.1:${portOf(front)}`);
    const code = await new Promise<number>((resolve) => browser.on('close', (c) => resolve(c)));
    expect(code).toBe(1011);
  });
});
