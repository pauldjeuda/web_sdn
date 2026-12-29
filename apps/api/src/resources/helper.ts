import { createServer, request, type Server } from 'node:http';
import { byId, RESTARTABLE_UNITS, type ResourceDef } from './catalog.js';
import type { CheckOutcome, Log, ResourceHost } from './host.js';

/**
 * Protocole entre l'API (sans privilège) et le service privilégié, sur une socket Unix :
 *   GET  /check/<ressource>    -> CheckOutcome
 *   POST /install/<ressource>  -> lignes JSON : {"log":"…"} puis {"done":true} ou {"error":"…"}
 *   POST /restart/<unité>      -> idem
 * Seuls un identifiant du catalogue ou une unité du catalogue sont acceptés. Aucun corps de requête n'est lu.
 */
export function createHelperServer(host: ResourceHost): Server {
  let busy = false;
  return createServer(async (req, res) => {
    req.resume();
    const match = /^\/(check|install|restart)\/([a-z0-9@._-]{1,64})$/.exec(req.url ?? '');
    const refuse = (status: number, error: string): void => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error }));
    };
    if (!match) return refuse(404, 'Action inconnue.');
    const [, action, name] = match as unknown as [string, 'check' | 'install' | 'restart', string];
    if (req.method !== (action === 'check' ? 'GET' : 'POST'))
      return refuse(405, 'Méthode refusée.');
    const def = action === 'restart' ? undefined : byId(name);
    if (action === 'restart' ? !RESTARTABLE_UNITS.includes(name) : !def)
      return refuse(404, 'Ressource inconnue du catalogue.');
    if (action === 'check') {
      try {
        const outcome = await host.check(def as ResourceDef);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(outcome));
      } catch (error) {
        refuse(500, error instanceof Error ? error.message : 'Erreur');
      }
      return;
    }
    // Une seule action modifiant l'hôte à la fois : apt et systemd ne supportent pas la concurrence.
    if (busy) return refuse(409, 'Une autre action est en cours sur l’hôte.');
    busy = true;
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    const log: Log = (line) => {
      res.write(`${JSON.stringify({ log: line })}\n`);
    };
    try {
      if (action === 'install') await host.install(def as ResourceDef, log);
      else await host.restart(name, log);
      res.end(`${JSON.stringify({ done: true })}\n`);
    } catch (error) {
      res.end(
        `${JSON.stringify({ error: error instanceof Error ? error.message : 'Erreur inconnue' })}\n`,
      );
    } finally {
      busy = false;
    }
  });
}

/** Vu de l'API : le service privilégié joint par sa socket Unix. */
export class RemoteHost implements ResourceHost {
  readonly name = 'remote' as const;
  constructor(private readonly socketPath: string) {}

  private call(
    method: 'GET' | 'POST',
    path: string,
    onLine?: (line: string) => void,
  ): Promise<{ status: number; text: string }> {
    return new Promise((resolve, reject) => {
      const req = request(
        { socketPath: this.socketPath, method, path, timeout: method === 'GET' ? 15_000 : 0 },
        (res) => {
          let buffer = '';
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            text += onLine ? '' : chunk;
            if (!onLine) return;
            buffer += chunk;
            let index: number;
            while ((index = buffer.indexOf('\n')) >= 0) {
              onLine(buffer.slice(0, index));
              buffer = buffer.slice(index + 1);
            }
          });
          res.on('end', () => {
            if (onLine && buffer) onLine(buffer);
            resolve({ status: res.statusCode ?? 0, text });
          });
          res.on('error', reject);
        },
      );
      req.on('timeout', () => req.destroy(new Error('délai dépassé')));
      req.on('error', (error) => reject(new HelperUnavailableError(error.message)));
      req.end();
    });
  }

  async check(def: ResourceDef): Promise<CheckOutcome> {
    const { status, text } = await this.call('GET', `/check/${def.id}`);
    if (status !== 200) throw new HelperUnavailableError(`réponse ${status}`);
    return JSON.parse(text) as CheckOutcome;
  }

  private async stream(path: string, log: Log): Promise<void> {
    let failure: string | null = 'Le service privilégié s’est interrompu avant la fin.';
    const { status } = await this.call('POST', path, (line) => {
      const message = JSON.parse(line) as { log?: string; done?: boolean; error?: string };
      if (message.log !== undefined) log(message.log);
      if (message.done) failure = null;
      if (message.error) failure = message.error;
    });
    if (status === 0) throw new HelperUnavailableError('aucune réponse');
    if (failure !== null) throw new Error(failure);
  }
  install(def: ResourceDef, log: Log): Promise<void> {
    return this.stream(`/install/${def.id}`, log);
  }
  restart(unit: string, log: Log): Promise<void> {
    return this.stream(`/restart/${unit}`, log);
  }
}

export class HelperUnavailableError extends Error {
  constructor(detail: string) {
    super(`Service privilégié de l’hôte injoignable (${detail}).`);
    this.name = 'HelperUnavailableError';
  }
}
