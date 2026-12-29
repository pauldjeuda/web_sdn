import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import http from 'node:http';
import https from 'node:https';
import mysql from 'mysql2/promise';
import { WebSocket } from 'ws';

export type Env = Record<string, string>;
export function readEnv(): Env {
  const raw = readFileSync(resolve(import.meta.dirname, '../../../../.env'), 'utf8');
  const env: Env = {};
  for (const line of raw.split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (line && !line.startsWith('#') && i > 0) env[line.slice(0, i)] = line.slice(i + 1);
  }
  return env;
}
export const env = readEnv();
export const BASE = process.env.SDN_TEST_BASE ?? 'https://localhost:8443';
export const ORIGIN = new URL(BASE).origin;
const caFile = process.env.SDN_TEST_CA ?? '/tmp/sdn-native/certs/ca.crt';
function readCa(): Buffer | undefined {
  try {
    return readFileSync(caFile);
  } catch {
    return undefined;
  }
}
const ca = readCa();

/** Requête HTTP(S) via node:http(s) afin de faire confiance à l'autorité locale sans désactiver la vérification TLS. */
export function rawRequest(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; headers: Headers; text: string }> {
  return new Promise((resolvePromise, reject) => {
    const target = new URL(url);
    const client = target.protocol === 'https:' ? https : http;
    const request = client.request(
      target,
      {
        method: init.method ?? 'GET',
        headers: {
          ...(init.headers ?? {}),
          ...(init.body !== undefined
            ? { 'content-length': String(Buffer.byteLength(init.body)) }
            : {}),
        },
        ...(ca ? { ca } : {}),
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          const headers = new Headers();
          for (const [name, value] of Object.entries(response.headers)) {
            if (Array.isArray(value)) value.forEach((item) => headers.append(name, item));
            else if (value !== undefined) headers.set(name, value);
          }
          resolvePromise({
            status: response.statusCode ?? 0,
            headers,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    request.on('error', reject);
    if (init.body !== undefined) request.write(init.body);
    request.end();
  });
}

export type Reply = { status: number; headers: Headers; json: any; text: string };
export class Client {
  private cookies = new Map<string, string>();
  constructor(public readonly label = 'anonyme') {}
  exportCookies(): Record<string, string> {
    return Object.fromEntries(this.cookies);
  }
  importCookies(values: Record<string, string>): void {
    for (const [k, v] of Object.entries(values)) this.cookies.set(k, v);
  }
  get cookieHeader(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  cookie(name: string): string | undefined {
    return this.cookies.get(name);
  }
  private absorb(headers: Headers): void {
    for (const line of headers.getSetCookie()) {
      const [pair] = line.split(';');
      const i = pair!.indexOf('=');
      const name = pair!.slice(0, i).trim();
      const value = pair!.slice(i + 1).trim();
      if (value === '') this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
  async request(
    method: string,
    path: string,
    opts: {
      body?: unknown;
      raw?: string;
      headers?: Record<string, string>;
      csrf?: boolean | string;
      idem?: boolean;
    } = {},
  ): Promise<Reply> {
    const headers: Record<string, string> = { origin: ORIGIN, ...(opts.headers ?? {}) };
    if (opts.csrf !== false && !['GET', 'HEAD'].includes(method)) {
      if (!this.cookies.has('sdn_csrf')) await this.refreshCsrf();
      headers['x-csrf-token'] =
        typeof opts.csrf === 'string' ? opts.csrf : (this.cookies.get('sdn_csrf') ?? '');
    }
    if (opts.idem !== false && !['GET', 'HEAD'].includes(method))
      headers['idempotency-key'] ??= `t-${crypto.randomUUID()}`;
    if (this.cookies.size) headers.cookie = this.cookieHeader;
    let body: string | undefined;
    if (opts.raw !== undefined) {
      body = opts.raw;
      headers['content-type'] ??= 'application/json';
    } else if (opts.body !== undefined) {
      body = JSON.stringify(opts.body);
      headers['content-type'] = 'application/json';
    }
    const response = await rawRequest(`${BASE}/api/v1${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body } : {}),
    });
    this.absorb(response.headers);
    const text = response.text;
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: response.status, headers: response.headers, json, text };
  }
  get(path: string): Promise<Reply> {
    return this.request('GET', path);
  }
  post(path: string, body?: unknown, headers?: Record<string, string>): Promise<Reply> {
    return this.request('POST', path, { body: body ?? {}, ...(headers ? { headers } : {}) });
  }
  async refreshCsrf(): Promise<void> {
    this.absorb(
      (
        await rawRequest(`${BASE}/api/v1/auth/csrf`, {
          headers: { origin: ORIGIN, ...(this.cookies.size ? { cookie: this.cookieHeader } : {}) },
        })
      ).headers,
    );
  }
  async login(email: string, password: string): Promise<Reply> {
    await this.refreshCsrf();
    return this.request('POST', '/auth/login', { body: { email, password }, idem: false });
  }
}

let adminClient: Client | undefined;
/** Administrateur de la pile (mot de passe lu dans .env, jamais affiché). */
export async function admin(): Promise<Client> {
  if (adminClient) return adminClient;
  const client = new Client('administrateur');
  const cacheFile = resolve(tmpdir(), 'sdn-int-admin.json');
  try {
    client.importCookies(JSON.parse(readFileSync(cacheFile, 'utf8')) as Record<string, string>);
    if ((await client.get('/auth/me')).status === 200) {
      adminClient = client;
      return client;
    }
  } catch {
    /* pas de session réutilisable */
  }
  const fresh = new Client('administrateur');
  return (adminClient = await loginAdmin(fresh, cacheFile));
}
/** Même convention que le test e2e : le nouveau mot de passe est conservé dans .env (ignoré par Git) sous E2E_ADMIN_PASSWORD. */
function persistAdminPassword(password: string): void {
  const file = resolve(import.meta.dirname, '../../../../.env');
  const content = readFileSync(file, 'utf8');
  const line = `E2E_ADMIN_PASSWORD=${password}`;
  writeFileSync(
    file,
    /^E2E_ADMIN_PASSWORD=.*$/m.test(content)
      ? content.replace(/^E2E_ADMIN_PASSWORD=.*$/m, line)
      : `${content.replace(/\n?$/, '\n')}${line}\n`,
    { mode: 0o600 },
  );
}
async function loginAdmin(client: Client, cacheFile: string): Promise<Client> {
  const email = env.ADMIN_EMAIL ?? 'admin@sdn.local';
  const password = env.E2E_ADMIN_PASSWORD ?? env.ADMIN_INITIAL_PASSWORD!;
  const reply = await client.login(email, password);
  if (reply.status !== 200)
    throw new Error(
      `Connexion administrateur impossible (${reply.status}). Lancez la pile et vérifiez .env.`,
    );
  if (reply.json.user.doit_changer_mot_de_passe) {
    const next = `Adm-${crypto.randomUUID()}-Zx9`;
    const changed = await client.post('/auth/change-password', {
      currentPassword: password,
      newPassword: next,
    });
    if (changed.status !== 200)
      throw new Error('Changement du mot de passe administrateur impossible.');
    persistAdminPassword(next);
  }
  writeFileSync(cacheFile, JSON.stringify(client.exportCookies()), { mode: 0o600 });
  return client;
}
export type TestUser = { client: Client; email: string; password: string; id: string };
/** Crée un compte jetable du rôle voulu, change son mot de passe initial et le connecte. */
export async function createUser(
  role: 'observateur' | 'operateur' | 'administrateur',
  options: { changePassword?: boolean } = {},
): Promise<TestUser> {
  const a = await admin();
  const email = `t-${role}-${crypto.randomUUID().slice(0, 8)}@sdn.test`;
  const created = await a.post('/users', { nom: `Test ${role}`, email, role });
  if (created.status !== 201)
    throw new Error(`Création du compte de test refusée (${created.status}).`);
  const client = new Client(role);
  let password = created.json.mot_de_passe_initial as string;
  const logged = await client.login(email, password);
  if (logged.status !== 200)
    throw new Error(`Connexion du compte de test refusée (${logged.status}).`);
  if (options.changePassword !== false) {
    const next = `Neuf-${crypto.randomUUID()}-Qz7`;
    const changed = await client.post('/auth/change-password', {
      currentPassword: password,
      newPassword: next,
    });
    if (changed.status !== 200) throw new Error('Changement du mot de passe de test impossible.');
    password = next;
  }
  return { client, email, password, id: created.json.user.id };
}
export async function sql<T = unknown>(query: string, params: unknown[] = []): Promise<T[]> {
  const connection = await mysql.createConnection({
    host: process.env.SDN_TEST_DB_HOST ?? '127.0.0.1',
    port: Number(env.DB_PORT ?? 3306),
    user: env.DB_APP_USER,
    password: env.DB_APP_PASSWORD,
    database: env.DB_NAME,
    allowPublicKeyRetrieval: true,
  });
  try {
    const [rows] = await connection.query(query, params);
    return rows as T[];
  } finally {
    await connection.end();
  }
}
export type WsOutcome = {
  opened: boolean;
  status?: number;
  events: Array<{ event: string; data: unknown }>;
  close: () => void;
};
export function openWs(options: {
  origin?: string | null;
  cookie?: string;
  path?: string;
}): Promise<WsOutcome> {
  return new Promise((resolvePromise) => {
    const url = BASE.replace(/^http/, 'ws') + (options.path ?? '/ws');
    const headers: Record<string, string> = {};
    if (options.origin !== null) headers.origin = options.origin ?? ORIGIN;
    if (options.cookie) headers.cookie = options.cookie;
    const socket = new WebSocket(url, { headers, ...(ca ? { ca } : {}) });
    const events: WsOutcome['events'] = [];
    socket.on('message', (raw) => {
      try {
        events.push(JSON.parse(String(raw)));
      } catch {
        /* ignoré */
      }
    });
    socket.on('open', () => resolvePromise({ opened: true, events, close: () => socket.close() }));
    socket.on('unexpected-response', (_req, res) => {
      resolvePromise({
        opened: false,
        status: res.statusCode ?? 0,
        events,
        close: () => undefined,
      });
    });
    socket.on('error', () => undefined);
  });
}
export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
