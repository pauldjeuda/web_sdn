import { createServer, type IncomingMessage } from 'node:http';
import { readFileSync } from 'node:fs';
import { QueryTypes } from 'sequelize';
import { WebSocket, WebSocketServer } from 'ws';
import type { Role } from '@sdn/shared';
import { app, authenticateSessionCookie, redis } from './app.js';
import { config, originAllowed } from './config.js';
import { closeEventPublisher, subscribeSdnEvents, type SdnEvent } from './events.js';
import { initializeDatabase, sequelize } from './db.js';
import { operationsQueue } from './jobs.js';
import { bridgeConsole } from './console-proxy.js';
import { consoleTicketKey } from './topology-routes.js';
import { prepareOnStart } from './resources/service.js';
import { startMetricsCollector } from './monitoring.js';

type ClientState = {
  socket: WebSocket;
  cookie: string;
  userId: string;
  role: Role;
  alive: boolean;
  expiresAt: number;
};
const roleRank: Record<Role, number> = { observateur: 0, operateur: 1, administrateur: 2 };

async function bootstrap(): Promise<void> {
  await initializeDatabase();
  const server = createServer(app);
  const webSockets = new WebSocketServer({
    noServer: true,
    maxPayload: 16 * 1024,
    perMessageDeflate: false,
  });
  const clients = new Map<WebSocket, ClientState>();
  const denyUpgrade = (
    socket: import('node:stream').Duplex,
    status: 401 | 403 | 404 | 503,
  ): void => {
    const phrase = (
      {
        401: 'Unauthorized',
        403: 'Forbidden',
        404: 'Not Found',
        503: 'Service Unavailable',
      } as const
    )[status];
    socket.write(`HTTP/1.1 ${status} ${phrase}\r\nConnection: close\r\n\r\n`);
    socket.destroy();
  };
  const eventShutdown = await subscribeSdnEvents((event: SdnEvent) => {
    const encoded = JSON.stringify({ event: event.type, ts: event.occurred_at, data: event.data });
    for (const client of clients.values()) {
      if (
        client.socket.readyState === WebSocket.OPEN &&
        roleRank[client.role] >= roleRank[event.minimum_role]
      )
        client.socket.send(encoded);
    }
  });
  const stopMetrics = startMetricsCollector();
  const consoleSockets = new WebSocketServer({
    noServer: true,
    maxPayload: 1024 * 1024,
    perMessageDeflate: false,
    handleProtocols: (protocols) => (protocols.has('binary') ? 'binary' : false),
  });
  /** Console VNC : origine contrôlée, session valide (rôle opérateur) et ticket à usage unique (GETDEL), lié à l'utilisateur et à la machine. */
  const handleConsoleUpgrade = async (
    request: IncomingMessage,
    socket: import('node:stream').Duplex,
    head: Buffer,
  ): Promise<void> => {
    try {
      if (!originAllowed(request.headers.origin)) return denyUpgrade(socket, 403);
      const authenticated = await authenticateSessionCookie(request.headers.cookie ?? '');
      if (!authenticated) return denyUpgrade(socket, 401);
      if (roleRank[authenticated.user.role] < roleRank.operateur) return denyUpgrade(socket, 403);
      const ticket =
        new URL(request.url ?? '/', 'http://localhost').searchParams.get('ticket') ?? '';
      const raw = ticket ? await redis.getdel(consoleTicketKey(ticket)) : null;
      if (!raw) return denyUpgrade(socket, 401);
      const grant = JSON.parse(raw) as { user: string; machine: string };
      if (grant.user !== authenticated.user.id) return denyUpgrade(socket, 403);
      const [machine] = await sequelize.query<{ nom: string }>(
        'SELECT nom FROM machines WHERE id=:id AND supprime_le IS NULL',
        { replacements: { id: grant.machine }, type: QueryTypes.SELECT },
      );
      if (!machine) return denyUpgrade(socket, 404);
      const upstream = `${config.INFRA_URL.replace(/^http/, 'ws')}/vms/${encodeURIComponent(machine.nom)}/console`;
      const { ADAPTER_CA_PATH, ADAPTER_CERT_PATH, ADAPTER_KEY_PATH } = config;
      if (!ADAPTER_CA_PATH || !ADAPTER_CERT_PATH || !ADAPTER_KEY_PATH)
        return denyUpgrade(socket, 503);
      const tls = {
        ca: readFileSync(ADAPTER_CA_PATH),
        cert: readFileSync(ADAPTER_CERT_PATH),
        key: readFileSync(ADAPTER_KEY_PATH),
      };
      consoleSockets.handleUpgrade(request, socket, head, (webSocket) => {
        bridgeConsole(webSocket, upstream, config.ADAPTER_TOKEN, tls);
      });
    } catch {
      denyUpgrade(socket, 503);
    }
  };
  server.on('upgrade', (request: IncomingMessage, socket, head) => {
    void (async () => {
      const pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
      if (pathname === '/ws/console') return void handleConsoleUpgrade(request, socket, head);
      if (pathname !== '/ws') return denyUpgrade(socket, 404);
      if (!originAllowed(request.headers.origin)) return denyUpgrade(socket, 403);
      if (clients.size >= 200) return denyUpgrade(socket, 503);
      const authenticated = await authenticateSessionCookie(request.headers.cookie ?? '');
      if (!authenticated) return denyUpgrade(socket, 401);
      webSockets.handleUpgrade(request, socket, head, (webSocket) => {
        const state: ClientState = {
          socket: webSocket,
          cookie: request.headers.cookie ?? '',
          userId: authenticated.user.id,
          role: authenticated.user.role,
          alive: true,
          expiresAt: authenticated.expiresAt,
        };
        clients.set(webSocket, state);
        webSocket.on('pong', () => {
          state.alive = true;
        });
        webSocket.on('close', () => clients.delete(webSocket));
        webSocket.on('error', () => clients.delete(webSocket));
        webSocket.send(
          JSON.stringify({
            event: 'session.ready',
            ts: new Date().toISOString(),
            data: { expires_at: new Date(authenticated.expiresAt).toISOString() },
          }),
        );
      });
    })().catch(() => denyUpgrade(socket, 503));
  });
  const heartbeat = setInterval(() => {
    for (const state of clients.values()) {
      if (!state.alive || state.expiresAt <= Date.now()) {
        state.socket.close(4401, 'Session expired');
        clients.delete(state.socket);
        continue;
      }
      state.alive = false;
      state.socket.ping();
      void authenticateSessionCookie(state.cookie)
        .then((authenticated) => {
          if (!authenticated || authenticated.user.id !== state.userId) {
            if (state.socket.readyState === WebSocket.OPEN)
              state.socket.send(
                JSON.stringify({
                  event: 'session.revoked',
                  ts: new Date().toISOString(),
                  data: {},
                }),
              );
            state.socket.close(4401, 'Session revoked');
            clients.delete(state.socket);
            return;
          }
          state.role = authenticated.user.role;
          state.expiresAt = authenticated.expiresAt;
        })
        .catch(() => {
          state.socket.close(1013, 'Session check unavailable');
          clients.delete(state.socket);
        });
    }
  }, 25_000);
  heartbeat.unref();
  server.listen(config.API_PORT, config.API_HOST, () =>
    process.stdout.write(`API SDN prête sur :${config.API_PORT}\n`),
  );
  void prepareOnStart().catch((error: unknown) =>
    process.stderr.write(
      `Préparation des ressources : ${error instanceof Error ? error.message : 'erreur'}\n`,
    ),
  );
  let stopping = false;
  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    clearInterval(heartbeat);
    for (const state of clients.values()) state.socket.close(1001, 'Server shutting down');
    server.close(() => {
      void Promise.allSettled([
        stopMetrics(),
        eventShutdown(),
        closeEventPublisher(),
        sequelize.close(),
        redis.quit(),
        operationsQueue.close(),
      ]);
    });
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

bootstrap().catch((error: unknown) => {
  process.stderr.write(
    `Démarrage impossible : ${error instanceof Error ? error.message : 'erreur inconnue'}\n`,
  );
  process.exit(1);
});
