import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import argon2 from 'argon2';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import jwt from 'jsonwebtoken';
import { Redis } from 'ioredis';
import { QueryTypes, type Transaction } from 'sequelize';
import type { Role } from '@sdn/shared';
import { appendAudit } from './audit.js';
import { digest, hit } from './ratelimit.js';
import { ACTIVE_STATUSES } from './operation-states.js';
import { expressRouteKeys, findRoute, isMutation, roleAllows } from './access.js';
import { config, originAllowed } from './config.js';
import { sequelize, User } from './db.js';
import { operationsQueue } from './jobs.js';
import { publishSdnEvent } from './events.js';
import { registerTopologyRoutes } from './topology-routes.js';
import { registerRollbackRoutes } from './rollback-routes.js';
import { registerAuditRoutes } from './audit-routes.js';
import { registerResourceRoutes } from './resources-routes.js';
import { registerSetupRoutes } from './setup-routes.js';
import { registerAccountRoutes } from './accounts-routes.js';
import { registerMetricsRoutes } from './metrics-routes.js';
import { registerPolicyRoutes } from './policies-routes.js';
import { registerFlowRoutes } from './flows-routes.js';
import { registerAuthRoutes } from './auth-routes.js';
import { registerMonitoringRoutes } from './monitoring-routes.js';
import { registerMachineRoutes } from './machine-routes.js';
import { registerSimulatorRoutes } from './simulator-routes.js';
import { registerUserManagementRoutes } from './user-management-routes.js';
import { registerOperationReadRoutes } from './operation-read-routes.js';

type SessionClaims = jwt.JwtPayload & { role: Role; tv: number; sub: string; iat: number };
declare global {
  namespace Express {
    interface Request {
      user?: User;
      requestId: string;
    }
  }
}
const app = express();
const redis = new Redis(config.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 2 });
function readKey(path: string, description: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    process.stderr.write(
      `${description} introuvable. Lancez npm run keys:gen avant le démarrage.\n`,
    );
    process.exit(1);
  }
}
const privateKey = readKey(config.JWT_PRIVATE_KEY_PATH, 'Clé privée JWT');
const publicKey = readKey(config.JWT_PUBLIC_KEY_PATH, 'Clé publique JWT');
const dummyPasswordHash = await argon2.hash('compte-inexistant-ne-peut-pas-se-connecter', {
  type: argon2.argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
});
app.disable('x-powered-by');
app.set('trust proxy', config.TRUST_PROXY_HOPS);
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        frameAncestors: ["'none'"],
      },
    },
    ...(config.NODE_ENV === 'production'
      ? { hsts: { maxAge: 31_536_000, includeSubDomains: true } }
      : { hsts: false }),
    referrerPolicy: { policy: 'no-referrer' },
  }),
);
// La vérification d'un export (jusqu'à 10 000 entrées) reçoit le fichier entier ; seule cette route accepte un corps volumineux.
app.use('/api/v1/audit/export/verify', express.json({ limit: '12mb', strict: true }));
app.use(express.json({ limit: '256kb', strict: true }));
app.use((req, res, next) => {
  const headerId = req.get('x-request-id');
  req.requestId = headerId && /^[0-9a-f-]{36}$/i.test(headerId) ? headerId : crypto.randomUUID();
  res.setHeader('X-Request-Id', req.requestId);
  next();
});
app.use((req, res, next) => {
  const origin = req.get('origin');
  if (origin && !originAllowed(origin))
    return problem(res, 403, 'FORBIDDEN_ROLE', 'Origine refusée.');
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
  }
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type,X-CSRF-Token,Idempotency-Key,If-Match',
    );
    return res.status(204).end();
  }
  next();
});
app.use('/api/v1', async (req, res, next) => {
  try {
    const spec = findRoute(req.method, req.path);
    if (!spec) return problem(res, 404, 'NOT_FOUND', 'Cette route n’existe pas.');
    if (spec.access === 'public') {
      if (req.path === '/setup/admin') {
        const cookies = parseCookies(req.headers.cookie ?? '');
        const csrf = req.get('x-csrf-token') ?? '';
        if (!cookies.sdn_csrf || !csrf || !safeEqual(cookies.sdn_csrf, csrf))
          return problem(res, 403, 'VALIDATION_FAILED', 'Jeton CSRF manquant ou invalide.');
      }
      if (req.path === '/auth/login') {
        const cookies = parseCookies(req.headers.cookie ?? '');
        const csrf = req.get('x-csrf-token') ?? '';
        if (!cookies.sdn_csrf || !csrf || !safeEqual(cookies.sdn_csrf, csrf))
          return problem(res, 403, 'VALIDATION_FAILED', 'Jeton CSRF manquant ou invalide.');
        try {
          const ipKey = `login:ip:${req.ip ?? 'inconnue'}`;
          const byIp = await hit(
            redis,
            ipKey,
            config.RATE_LIMIT_LOGIN_IP_MAX,
            config.RATE_LIMIT_LOGIN_WINDOW_SEC,
          );
          const email = typeof req.body?.email === 'string' ? req.body.email.toLowerCase() : '';
          const accountKey = email ? `login:compte:${digest(email)}` : '';
          res.locals.loginLimiterKeys = [ipKey, accountKey].filter(Boolean);
          const byAccount = email
            ? await hit(
                redis,
                accountKey,
                config.RATE_LIMIT_LOGIN_ACCOUNT_MAX,
                config.RATE_LIMIT_LOGIN_WINDOW_SEC,
              )
            : { allowed: true, retryAfterSec: 0 };
          if (!byIp.allowed || !byAccount.allowed) {
            res.setHeader(
              'Retry-After',
              String(Math.max(byIp.retryAfterSec, byAccount.retryAfterSec)),
            );
            await appendAudit({
              authorEmail: email || 'inconnu',
              action: 'auth.rate_limited',
              targetType: 'utilisateur',
              targetId: email || 'inconnu',
              result: 'refus',
              ip: req.ip ?? '',
              userAgent: req.get('user-agent') ?? '',
            });
            return problem(res, 429, 'RATE_LIMITED', 'Trop de tentatives. Réessayez plus tard.');
          }
        } catch {
          return problem(
            res,
            503,
            'ADAPTER_UNAVAILABLE',
            'Le service de session est indisponible.',
          );
        }
      }
      return next();
    }
    const token = parseCookies(req.headers.cookie ?? '').sdn_session;
    if (!token) return problem(res, 401, 'AUTH_INVALID_CREDENTIALS', 'Connexion requise.');
    const claims = jwt.verify(token, publicKey, { algorithms: ['RS256'] }) as SessionClaims;
    const user = await User.findByPk(claims.sub);
    if (!user || user.etat !== 'actif' || user.tokenVersion !== claims.tv)
      return problem(res, 401, 'AUTH_INVALID_CREDENTIALS', 'Session expirée.');
    req.user = user;
    if (!roleAllows(user.role, spec.access)) {
      await appendAudit({
        authorId: user.id,
        authorEmail: user.email,
        action: 'acces.refuse',
        targetType: 'route',
        targetId: `${req.method} ${req.path}`.slice(0, 190),
        result: 'refus',
        ip: req.ip ?? '',
        userAgent: req.get('user-agent') ?? '',
        after: { role: user.role, requis: spec.access },
      });
      return problem(res, 403, 'FORBIDDEN_ROLE', 'Votre rôle ne permet pas cette action.');
    }
    if (user.doitChangerMotDePasse && !spec.passwordChangeAllowed)
      return problem(
        res,
        403,
        'AUTH_PASSWORD_CHANGE_REQUIRED',
        'Changez votre mot de passe pour continuer.',
      );
    if (isMutation(req.method)) {
      const cookies = parseCookies(req.headers.cookie ?? '');
      const csrf = req.get('x-csrf-token') ?? '';
      if (!cookies.sdn_csrf || !csrf || !safeEqual(cookies.sdn_csrf, csrf))
        return problem(res, 403, 'VALIDATION_FAILED', 'Jeton CSRF manquant ou invalide.');
    }
    const limits: Array<[string, number]> = [[`api:${user.id}`, config.RATE_LIMIT_API_PER_MIN]];
    if (isMutation(req.method))
      limits.push([`mut:${user.id}`, config.RATE_LIMIT_MUTATIONS_PER_MIN]);
    for (const [key, max] of limits) {
      const result = await hit(redis, key, max, 60);
      if (!result.allowed) {
        res.setHeader('Retry-After', String(result.retryAfterSec));
        if (result.count === max + 1)
          await appendAudit({
            authorId: user.id,
            authorEmail: user.email,
            action: 'api.rate_limited',
            targetType: 'route',
            targetId: `${req.method} ${req.path}`.slice(0, 190),
            result: 'refus',
            ip: req.ip ?? '',
          });
        return problem(
          res,
          429,
          'RATE_LIMITED',
          'Trop de requêtes. Réessayez dans quelques instants.',
        );
      }
    }
    if (spec.idempotent) {
      const handled = await applyIdempotency(req, res, user);
      if (handled) return;
    }
    next();
  } catch (error) {
    // Seul un jeton invalide ou expiré est une erreur d'authentification ; toute autre panne (base, Redis, audit) reste une erreur serveur.
    if (error instanceof jwt.JsonWebTokenError)
      return problem(res, 401, 'AUTH_INVALID_CREDENTIALS', 'Session invalide.');
    return next(error);
  }
});

/**
 * Cahier §5.5 « Aucun effet en double » : toute mutation idempotente exige `Idempotency-Key`.
 * Une même clé (même utilisateur, même requête) rejoue la réponse d'origine sans réexécuter l'action ;
 * la même clé avec une requête différente est refusée ; une exécution en cours renvoie 409.
 */
async function applyIdempotency(req: Request, res: Response, user: User): Promise<boolean> {
  const key = validIdempotency(req);
  if (!key) {
    problem(
      res,
      422,
      'VALIDATION_FAILED',
      'L’en-tête Idempotency-Key est requis (8 à 80 caractères).',
    );
    return true;
  }
  const fingerprint = createHash('sha256')
    .update(`${req.method} ${req.originalUrl.split('?')[0]} ${JSON.stringify(req.body ?? {})}`)
    .digest('hex');
  const redisKey = `idem:${user.id}:${digest(key)}`;
  if (redis.status === 'wait') await redis.connect();
  const claimed = await redis.set(
    redisKey,
    JSON.stringify({ state: 'en_cours', fingerprint }),
    'EX',
    86_400,
    'NX',
  );
  if (claimed !== 'OK') {
    const previous = JSON.parse((await redis.get(redisKey)) ?? 'null') as {
      state: string;
      fingerprint: string;
      status?: number;
      type?: string;
      body?: string;
      location?: string;
    } | null;
    if (!previous) {
      problem(
        res,
        409,
        'IDEMPOTENCY_IN_PROGRESS',
        'Une requête avec cette clé vient d’expirer ; réessayez.',
      );
      return true;
    }
    if (previous.fingerprint !== fingerprint) {
      problem(
        res,
        422,
        'IDEMPOTENCY_KEY_REUSED',
        'Cette clé d’idempotence a déjà servi pour une autre requête.',
      );
      return true;
    }
    if (previous.state === 'en_cours') {
      problem(
        res,
        409,
        'IDEMPOTENCY_IN_PROGRESS',
        'Cette requête est déjà en cours de traitement.',
      );
      return true;
    }
    res.setHeader('Idempotent-Replayed', 'true');
    if (previous.location) res.setHeader('Location', previous.location);
    res
      .status(previous.status ?? 200)
      .type(previous.type ?? 'application/json')
      .send(previous.body ?? '');
    return true;
  }
  let stored = false;
  const store = (body: unknown): void => {
    if (stored) return;
    stored = true;
    const status = res.statusCode;
    if (status >= 500 || status === 429) void redis.del(redisKey);
    else
      void redis.set(
        redisKey,
        JSON.stringify({
          state: 'terminee',
          fingerprint,
          status,
          type: String(res.get('Content-Type') ?? 'application/json').split(';')[0],
          body: typeof body === 'string' ? redactSecrets(body) : '',
          location: res.get('Location') ?? undefined,
        }),
        'EX',
        86_400,
      );
  };
  const send = res.send.bind(res) as (body?: unknown) => Response;
  res.send = ((body?: unknown): Response => {
    store(body);
    return send(body);
  }) as typeof res.send;
  const end = res.end.bind(res) as (...args: unknown[]) => Response;
  res.end = ((...args: unknown[]): Response => {
    store(undefined);
    return end(...args);
  }) as typeof res.end;
  return false;
}

function problem(
  res: Response,
  status: number,
  code: string,
  detail: string,
  extra: Record<string, unknown> = {},
): Response {
  return res
    .status(status)
    .type('application/problem+json')
    .json({
      type: `https://sdn.local/errors/${code}`,
      title: status === 401 ? 'Authentification requise' : 'Requête refusée',
      status,
      code,
      detail,
      ...extra,
    });
}
function parseCookies(header: string): Record<string, string> {
  return Object.fromEntries(
    header
      .split(';')
      .map((part) => part.trim().split('=').map(decodeURIComponent))
      .filter((pair) => pair.length === 2) as [string, string][],
  );
}
function safeEqual(left: string, right: string): boolean {
  const a = createHash('sha256').update(left).digest();
  const b = createHash('sha256').update(right).digest();
  return timingSafeEqual(a, b);
}
/** Un secret ne doit jamais être conservé dans le cache de rejeu : le rejeu renvoie la réponse sans le mot de passe initial. */
function redactSecrets(raw: string): string {
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    if (value && typeof value === 'object' && 'mot_de_passe_initial' in value) {
      delete value.mot_de_passe_initial;
      value.mot_de_passe_initial_masque = true;
      return JSON.stringify(value);
    }
  } catch {
    /* corps non JSON : conservé tel quel */
  }
  return raw;
}
function userDto(user: User): Record<string, unknown> {
  return {
    id: user.id,
    nom: user.nom,
    email: user.email,
    role: user.role,
    doit_changer_mot_de_passe: user.doitChangerMotDePasse,
  };
}
type DbOperation = {
  id: string;
  type: string;
  cible_type: string;
  cible_id: string;
  parametres: unknown;
  etat_precedent: unknown;
  etapes: unknown;
  statut: string;
  annulee_par_id: string | null;
  operation_parente_id: string | null;
  cree_le: Date;
  debut: Date;
  fin: Date | null;
  duree_ms: number | null;
  erreur: unknown;
};
type DbMachine = {
  id: string;
  hote_id: string;
  switch_id: string;
  nom: string;
  etat: string;
  vcpu: number;
  memoire_mo: number;
  disque_go: number;
  image: string;
  adresse_mac: string;
  adresse_ip: string | null;
  port_ovs: string | null;
  statut_sync: string;
  version: number;
  switch_nom?: string;
  dpid?: string;
};
async function selectRows<T extends object>(
  sql: string,
  replacements: Record<string, unknown> = {},
): Promise<T[]> {
  return sequelize.query<T>(sql, { replacements, type: QueryTypes.SELECT });
}
function decoded<T>(value: T | string | null): T | null {
  return value === null ? null : typeof value === 'string' ? (JSON.parse(value) as T) : value;
}
const ACTIVE_SQL = ACTIVE_STATUSES.map((status) => `'${status}'`).join(',');
/** RG8 : opération active qui touche déjà une des machines (opération directe ou modèle de politique). */
async function activeOperationOnMachines(ids: string[]): Promise<string | undefined> {
  if (!ids.length) return undefined;
  const [row] = await selectRows<{ id: string }>(
    `SELECT id FROM operations WHERE statut IN (${ACTIVE_SQL}) AND ((cible_type='machines' AND cible_id IN (:ids)) OR (type IN ('appliquer_modele','retirer_modele') AND JSON_OVERLAPS(JSON_EXTRACT(parametres,'$.machine_ids'), CAST(:json AS JSON)))) LIMIT 1`,
    { ids, json: JSON.stringify(ids) },
  );
  return row?.id;
}
function validIdempotency(req: Request): string | undefined {
  const key = req.get('Idempotency-Key');
  return key && /^[A-Za-z0-9._:-]{8,80}$/.test(key) ? key : undefined;
}
async function queueOperation(input: {
  id?: string;
  type: string;
  targetType: string;
  targetId: string;
  user: User;
  params: Record<string, unknown>;
  snapshot?: unknown;
  idempotencyKey: string;
  parentId?: string;
  transaction?: Transaction;
}): Promise<{ id: string; duplicate: boolean }> {
  const existing = await sequelize.query<{ id: string; parametres: unknown }>(
    'SELECT id,parametres FROM operations WHERE auteur_id=:author AND cle_idempotence=:key LIMIT 1',
    {
      replacements: { author: input.user.id, key: input.idempotencyKey },
      type: QueryTypes.SELECT,
      ...(input.transaction ? { transaction: input.transaction } : {}),
    },
  );
  if (existing[0]) return { id: existing[0].id, duplicate: true };
  const id = input.id ?? randomUUID();
  await sequelize.query(
    `INSERT INTO operations (id,type,cible_type,cible_id,parametres,etat_precedent,etapes,statut,erreur,auteur_id,operation_parente_id,cle_idempotence,debut)
     VALUES (:id,:type,:targetType,:targetId,:params,:snapshot,JSON_ARRAY(),'en_attente',NULL,:author,:parent,:key,NOW(3))`,
    {
      replacements: {
        id,
        type: input.type,
        targetType: input.targetType,
        targetId: input.targetId,
        params: JSON.stringify(input.params),
        snapshot: input.snapshot === undefined ? null : JSON.stringify(input.snapshot),
        author: input.user.id,
        parent: input.parentId ?? null,
        key: input.idempotencyKey,
      },
      ...(input.transaction ? { transaction: input.transaction } : {}),
    },
  );
  if (!input.transaction) await publishOperation(id, input);
  return { id, duplicate: false };
}
async function publishOperation(
  id: string,
  input: { type: string; targetType: string; targetId: string; user: User },
): Promise<void> {
  await appendAudit({
    authorId: input.user.id,
    authorEmail: input.user.email,
    action: 'operation.created',
    targetType: input.targetType,
    targetId: input.targetId,
    operationId: id,
    after: { type: input.type, statut: 'en_attente' },
  });
  await publishSdnEvent({
    type: 'operation.updated',
    minimum_role: 'operateur',
    data: {
      id,
      type: input.type,
      statut: 'en_attente',
      cible: { type: input.targetType, id: input.targetId },
    },
  });
  try {
    await operationsQueue.add(
      'execute',
      { operationId: id },
      { jobId: id, attempts: 1, removeOnComplete: 1000, removeOnFail: 1000 },
    );
  } catch (error) {
    await sequelize.query(
      "UPDATE operations SET statut='echec', erreur=:error, fin=NOW(3) WHERE id=:id",
      {
        replacements: {
          id,
          error: JSON.stringify({
            detail: error instanceof Error ? error.message : 'File indisponible.',
          }),
        },
      },
    );
    throw error;
  }
}
function setSession(res: Response, user: User): void {
  const now = Math.floor(Date.now() / 1000);
  const maxAge = config.SESSION_ABSOLUTE_HOURS * 3600;
  const token = jwt.sign(
    {
      sub: user.id,
      role: user.role,
      tv: user.tokenVersion,
      iat: now,
      exp: now + Math.min(maxAge, config.JWT_TTL_MINUTES * 60),
      jti: randomBytes(16).toString('hex'),
    },
    privateKey,
    { algorithm: 'RS256' },
  );
  const secure = config.COOKIE_SECURE === 'true' ? '; Secure' : '';
  res.append(
    'Set-Cookie',
    `sdn_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.min(maxAge, config.JWT_TTL_MINUTES * 60)}${secure}`,
  );
}

export async function authenticateSessionCookie(
  cookieHeader: string,
): Promise<{ user: User; expiresAt: number } | null> {
  try {
    const token = parseCookies(cookieHeader).sdn_session;
    if (!token) return null;
    const claims = jwt.verify(token, publicKey, { algorithms: ['RS256'] }) as SessionClaims;
    const user = await User.findByPk(claims.sub);
    if (
      !user ||
      user.etat !== 'actif' ||
      user.tokenVersion !== claims.tv ||
      user.doitChangerMotDePasse
    )
      return null;
    return { user, expiresAt: Number(claims.exp ?? 0) * 1000 };
  } catch {
    return null;
  }
}

const api = express.Router();
registerAuthRoutes(api, { problem, redis, dummyPasswordHash, userDto, setSession });
registerMonitoringRoutes(api, { problem, selectRows, queueOperation, validIdempotency });
registerMachineRoutes(api, {
  problem,
  selectRows,
  validIdempotency,
  activeOperationOnMachines,
  queueOperation,
  publishOperation,
});
registerTopologyRoutes(api, { problem, selectRows, queueOperation, validIdempotency, redis });
registerFlowRoutes(api, { problem, selectRows, queueOperation, validIdempotency });
registerPolicyRoutes(api, {
  problem,
  selectRows,
  validIdempotency,
  publishOperation,
  activeOperationOnMachines,
});
registerSimulatorRoutes(api, { problem, selectRows });
registerUserManagementRoutes(api, { problem, userDto });
registerOperationReadRoutes(api, { problem, selectRows });
registerRollbackRoutes(api, { problem, selectRows, validIdempotency, publishOperation });
registerMetricsRoutes(api, { problem, selectRows });

registerAuditRoutes(api, { problem, privateKey });
registerAccountRoutes(api, { problem, userDto });
registerResourceRoutes(api, { problem });
registerSetupRoutes(api, { problem, userDto, setSession });
app.use('/api/v1', api);
app.use((_req, res) => problem(res, 404, 'NOT_FOUND', 'Cette route n’existe pas.'));
app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const known = error as { type?: string; status?: number };
  if (known.type === 'entity.parse.failed') {
    problem(res, 400, 'VALIDATION_FAILED', 'Le corps de la requête n’est pas un JSON valide.');
    return;
  }
  if (known.type === 'entity.too.large') {
    problem(res, 413, 'VALIDATION_FAILED', 'Le corps de la requête est trop volumineux.');
    return;
  }
  process.stderr.write(
    `request=${res.getHeader('X-Request-Id')} error=${error instanceof Error ? `${error.name}: ${error.message.slice(0, 200)}` : 'unknown'}\n`,
  );
  problem(res, 500, 'INTERNAL', 'Une erreur inattendue est survenue.');
});
export const declaredRouteKeys = (): string[] =>
  expressRouteKeys(api as unknown as Parameters<typeof expressRouteKeys>[0]);
export { app, redis, api };
