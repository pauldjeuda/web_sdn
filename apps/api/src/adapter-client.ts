import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';

export type AdapterTls = { ca: string; cert: string; key: string };
export type AdapterOptions = { token: string; timeoutMs: number; tls?: AdapterTls | undefined };

/** Charge les certificats une seule fois ; l'agent HTTPS impose la vérification du serveur (CA) et présente le certificat client. */
export function httpsAgentFor(tls: AdapterTls): HttpsAgent {
  return new HttpsAgent({
    ca: readFileSync(tls.ca),
    cert: readFileSync(tls.cert),
    key: readFileSync(tls.key),
    keepAlive: true,
    minVersion: 'TLSv1.2',
    rejectUnauthorized: true,
  });
}

/** Client des adaptateurs (agent, contrôleur, simulateur). HTTPS + mTLS lorsque `tls` est fourni. */
export class AdapterClient {
  private readonly agent: HttpsAgent | undefined;
  constructor(
    private readonly baseUrl: string,
    private readonly options: AdapterOptions,
  ) {
    const secure = baseUrl.startsWith('https:');
    if (options.tls && !secure) throw new Error('ADAPTER_TLS_REQUIRES_HTTPS');
    this.agent = options.tls ? httpsAgentFor(options.tls) : undefined;
  }

  async request<T>(
    path: string,
    init?: { method?: string; body?: string; headers?: Record<string, string> },
  ): Promise<T> {
    const url = new URL(`${this.baseUrl}${path}`);
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.options.token}`,
      'x-request-id': crypto.randomUUID(),
      ...(init?.body
        ? {
            'content-type': 'application/json',
            'content-length': String(Buffer.byteLength(init.body)),
          }
        : {}),
      ...init?.headers,
    };
    return new Promise<T>((resolve, reject) => {
      const req = send(
        url,
        { method: init?.method ?? 'GET', headers, ...(this.agent ? { agent: this.agent } : {}) },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('error', reject);
          response.on('end', () => {
            const status = response.statusCode ?? 0;
            if (status < 200 || status >= 300) return reject(new Error(`ADAPTER_${status}`));
            const text = Buffer.concat(chunks).toString('utf8');
            if (status === 204 || !text) return resolve(undefined as T);
            try {
              resolve(JSON.parse(text) as T);
            } catch {
              reject(new Error('ADAPTER_INVALID_JSON'));
            }
          });
        },
      );
      req.setTimeout(this.options.timeoutMs, () => req.destroy(new Error('ADAPTER_TIMEOUT')));
      req.on('error', reject);
      if (init?.body) req.write(init.body);
      req.end();
    });
  }
}
