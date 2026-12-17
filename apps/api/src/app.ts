import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import argon2 from 'argon2';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import jwt from 'jsonwebtoken';
import { Redis } from 'ioredis';
import { QueryTypes, type Transaction } from 'sequelize';
import { z } from 'zod';
import { computeImpact, compileIsolation, cookieForRule, detectConflicts, protectsManagement, type NetworkModel, type RuleSpec } from '@sdn/netmodel';
import { changePasswordSchema, createMachineSchema, createUserSchema, loginSchema, policyRequestSchema, ruleSchema, updateUserSchema, type Role } from '@sdn/shared';
import { appendAudit, listAudit, verifyAuditChain } from './audit.js';
import { digest, hit } from './ratelimit.js';
import { ACTIVE_STATUSES } from './operation-states.js';
import { expressRouteKeys, findRoute, isMutation, roleAllows } from './access.js';
import { config } from './config.js';
import { sequelize, User } from './db.js';
import { controllerClient, infraClient, simulatorClient } from './integrations.js';
import { operationsQueue } from './jobs.js';
import { publishSdnEvent } from './events.js';
import { pickFreeIp, pickFreeMac } from './allocation.js';
import { uniqueViolation } from './db-errors.js';
import { registerTopologyRoutes } from './topology-routes.js';
import { listAlerts } from './alerts.js';
import { METRICS_RETENTION_HOURS, readActiveAlerts, readMetricHistory } from './monitoring.js';
import { readLastReport, runReconciliation } from './reconciliation.js';

type SessionClaims = jwt.JwtPayload & { role: Role; tv: number; sub: string; iat: number };
declare global { namespace Express { interface Request { user?: User; requestId: string } } }
const app = express();
const redis = new Redis(config.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 2 });
function readKey(path: string, description: string): string {
  try { return readFileSync(path, 'utf8'); }
  catch { process.stderr.write(`${description} introuvable. Lancez npm run keys:gen avant le démarrage.\n`); process.exit(1); }
}
const privateKey = readKey(config.JWT_PRIVATE_KEY_PATH, 'Clé privée JWT');
const publicKey = readKey(config.JWT_PUBLIC_KEY_PATH, 'Clé publique JWT');
const dummyPasswordHash = await argon2.hash('compte-inexistant-ne-peut-pas-se-connecter', { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 });
app.disable('x-powered-by');
app.set('trust proxy', config.TRUST_PROXY_HOPS);
app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], imgSrc: ["'self'", 'data:'], connectSrc: ["'self'", 'ws:', 'wss:'], frameAncestors: ["'none'"] } }, ...(config.NODE_ENV === 'production' ? { hsts: { maxAge: 31_536_000, includeSubDomains: true } } : { hsts: false }), referrerPolicy: { policy: 'no-referrer' } }));
app.use(express.json({ limit: '256kb', strict: true }));
app.use((req, res, next) => {
  const headerId = req.get('x-request-id');
  req.requestId = headerId && /^[0-9a-f-]{36}$/i.test(headerId) ? headerId : crypto.randomUUID();
  res.setHeader('X-Request-Id', req.requestId); next();
});
app.use((req, res, next) => {
  const origin = req.get('origin');
  if (origin && origin !== config.APP_BASE_URL) return problem(res, 403, 'FORBIDDEN_ROLE', 'Origine refusée.');
  if (origin) { res.setHeader('Access-Control-Allow-Origin', config.APP_BASE_URL); res.setHeader('Access-Control-Allow-Credentials', 'true'); res.setHeader('Vary', 'Origin'); }
  if (req.method === 'OPTIONS') { res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS'); res.setHeader('Access-Control-Allow-Headers', 'Content-Type,X-CSRF-Token,Idempotency-Key,If-Match'); return res.status(204).end(); }
  next();
});
app.use('/api/v1', async (req, res, next) => {
  try {
    const spec = findRoute(req.method, req.path);
    if (!spec) return problem(res, 404, 'NOT_FOUND', 'Cette route n’existe pas.');
    if (spec.alias) { res.setHeader('Deprecation', 'true'); res.setHeader('Link', `</api/v1/topology${req.path}>; rel="successor-version"`); }
    if (spec.access === 'public') {
      if (req.path === '/auth/login') {
        const cookies = parseCookies(req.headers.cookie ?? ''); const csrf = req.get('x-csrf-token') ?? '';
        if (!cookies.sdn_csrf || !csrf || !safeEqual(cookies.sdn_csrf, csrf)) return problem(res, 403, 'VALIDATION_FAILED', 'Jeton CSRF manquant ou invalide.');
        try {
          const byIp = await hit(redis, `login:ip:${req.ip ?? 'inconnue'}`, config.RATE_LIMIT_LOGIN_IP_MAX, config.RATE_LIMIT_LOGIN_WINDOW_SEC);
          const email = typeof req.body?.email === 'string' ? req.body.email.toLowerCase() : '';
          const byAccount = email ? await hit(redis, `login:compte:${digest(email)}`, config.RATE_LIMIT_LOGIN_ACCOUNT_MAX, config.RATE_LIMIT_LOGIN_WINDOW_SEC) : { allowed: true, retryAfterSec: 0 };
          if (!byIp.allowed || !byAccount.allowed) {
            res.setHeader('Retry-After', String(Math.max(byIp.retryAfterSec, byAccount.retryAfterSec)));
            await appendAudit({ authorEmail: email || 'inconnu', action: 'auth.rate_limited', targetType: 'utilisateur', targetId: email || 'inconnu', result: 'refus', ip: req.ip ?? '', userAgent: req.get('user-agent') ?? '' });
            return problem(res, 429, 'RATE_LIMITED', 'Trop de tentatives. Réessayez plus tard.');
          }
        } catch { return problem(res, 503, 'ADAPTER_UNAVAILABLE', 'Le service de session est indisponible.'); }
      }
      return next();
    }
    const token = parseCookies(req.headers.cookie ?? '').sdn_session;
    if (!token) return problem(res, 401, 'AUTH_INVALID_CREDENTIALS', 'Connexion requise.');
    const claims = jwt.verify(token, publicKey, { algorithms: ['RS256'] }) as SessionClaims;
    const user = await User.findByPk(claims.sub);
    if (!user || user.etat !== 'actif' || user.tokenVersion !== claims.tv) return problem(res, 401, 'AUTH_INVALID_CREDENTIALS', 'Session expirée.');
    req.user = user;
    if (!roleAllows(user.role, spec.access)) {
      await appendAudit({ authorId: user.id, authorEmail: user.email, action: 'acces.refuse', targetType: 'route', targetId: `${req.method} ${req.path}`.slice(0, 190), result: 'refus', ip: req.ip ?? '', userAgent: req.get('user-agent') ?? '', after: { role: user.role, requis: spec.access } });
      return problem(res, 403, 'FORBIDDEN_ROLE', 'Votre rôle ne permet pas cette action.');
    }
    if (user.doitChangerMotDePasse && !spec.passwordChangeAllowed) return problem(res, 403, 'AUTH_PASSWORD_CHANGE_REQUIRED', 'Changez votre mot de passe pour continuer.');
    if (isMutation(req.method)) {
      const cookies = parseCookies(req.headers.cookie ?? ''); const csrf = req.get('x-csrf-token') ?? '';
      if (!cookies.sdn_csrf || !csrf || !safeEqual(cookies.sdn_csrf, csrf)) return problem(res, 403, 'VALIDATION_FAILED', 'Jeton CSRF manquant ou invalide.');
    }
    const limits: Array<[string, number]> = [[`api:${user.id}`, config.RATE_LIMIT_API_PER_MIN]];
    if (isMutation(req.method)) limits.push([`mut:${user.id}`, config.RATE_LIMIT_MUTATIONS_PER_MIN]);
    for (const [key, max] of limits) {
      const result = await hit(redis, key, max, 60);
      if (!result.allowed) {
        res.setHeader('Retry-After', String(result.retryAfterSec));
        if (result.count === max + 1) await appendAudit({ authorId: user.id, authorEmail: user.email, action: 'api.rate_limited', targetType: 'route', targetId: `${req.method} ${req.path}`.slice(0, 190), result: 'refus', ip: req.ip ?? '' });
        return problem(res, 429, 'RATE_LIMITED', 'Trop de requêtes. Réessayez dans quelques instants.');
      }
    }
    if (spec.idempotent) { const handled = await applyIdempotency(req, res, user); if (handled) return; }
    next();
  } catch (error) {
    // Seul un jeton invalide ou expiré est une erreur d'authentification ; toute autre panne (base, Redis, audit) reste une erreur serveur.
    if (error instanceof jwt.JsonWebTokenError) return problem(res, 401, 'AUTH_INVALID_CREDENTIALS', 'Session invalide.');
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
  if (!key) { problem(res, 422, 'VALIDATION_FAILED', 'L’en-tête Idempotency-Key est requis (8 à 80 caractères).'); return true; }
  const fingerprint = createHash('sha256').update(`${req.method} ${req.originalUrl.split('?')[0]} ${JSON.stringify(req.body ?? {})}`).digest('hex');
  const redisKey = `idem:${user.id}:${digest(key)}`;
  if (redis.status === 'wait') await redis.connect();
  const claimed = await redis.set(redisKey, JSON.stringify({ state: 'en_cours', fingerprint }), 'EX', 86_400, 'NX');
  if (claimed !== 'OK') {
    const previous = JSON.parse(await redis.get(redisKey) ?? 'null') as { state: string; fingerprint: string; status?: number; type?: string; body?: string; location?: string } | null;
    if (!previous) { problem(res, 409, 'IDEMPOTENCY_IN_PROGRESS', 'Une requête avec cette clé vient d’expirer ; réessayez.'); return true; }
    if (previous.fingerprint !== fingerprint) { problem(res, 422, 'IDEMPOTENCY_KEY_REUSED', 'Cette clé d’idempotence a déjà servi pour une autre requête.'); return true; }
    if (previous.state === 'en_cours') { problem(res, 409, 'IDEMPOTENCY_IN_PROGRESS', 'Cette requête est déjà en cours de traitement.'); return true; }
    res.setHeader('Idempotent-Replayed', 'true');
    if (previous.location) res.setHeader('Location', previous.location);
    res.status(previous.status ?? 200).type(previous.type ?? 'application/json').send(previous.body ?? '');
    return true;
  }
  let stored = false;
  const store = (body: unknown): void => {
    if (stored) return; stored = true;
    const status = res.statusCode;
    if (status >= 500 || status === 429) void redis.del(redisKey);
    else void redis.set(redisKey, JSON.stringify({ state: 'terminee', fingerprint, status, type: String(res.get('Content-Type') ?? 'application/json').split(';')[0], body: typeof body === 'string' ? redactSecrets(body) : '', location: res.get('Location') ?? undefined }), 'EX', 86_400);
  };
  const send = res.send.bind(res) as (body?: unknown) => Response;
  res.send = ((body?: unknown): Response => { store(body); return send(body); }) as typeof res.send;
  const end = res.end.bind(res) as (...args: unknown[]) => Response;
  res.end = ((...args: unknown[]): Response => { store(undefined); return end(...args); }) as typeof res.end;
  return false;
}

function problem(res: Response, status: number, code: string, detail: string, extra: Record<string, unknown> = {}): Response {
  return res.status(status).type('application/problem+json').json({ type: `https://sdn.local/errors/${code}`, title: status === 401 ? 'Authentification requise' : 'Requête refusée', status, code, detail, ...extra });
}
function parseCookies(header: string): Record<string, string> { return Object.fromEntries(header.split(';').map((part) => part.trim().split('=').map(decodeURIComponent)).filter((pair) => pair.length === 2) as [string, string][]); }
function safeEqual(left: string, right: string): boolean { const a = createHash('sha256').update(left).digest(); const b = createHash('sha256').update(right).digest(); return timingSafeEqual(a, b); }
/** Un secret ne doit jamais être conservé dans le cache de rejeu : le rejeu renvoie la réponse sans le mot de passe initial. */
function redactSecrets(raw: string): string {
  try { const value = JSON.parse(raw) as Record<string, unknown>; if (value && typeof value === 'object' && 'mot_de_passe_initial' in value) { delete value.mot_de_passe_initial; value.mot_de_passe_initial_masque = true; return JSON.stringify(value); } } catch { /* corps non JSON : conservé tel quel */ }
  return raw;
}
function userDto(user: User): Record<string, unknown> { return { id: user.id, nom: user.nom, email: user.email, role: user.role, doit_changer_mot_de_passe: user.doitChangerMotDePasse }; }
type DbOperation = { id: string; type: string; cible_type: string; cible_id: string; parametres: unknown; etat_precedent: unknown; etapes: unknown; statut: string; annulee_par_id: string | null; operation_parente_id: string | null; cree_le: Date; debut: Date; fin: Date | null; duree_ms: number | null; erreur: unknown };
type DbMachine = { id: string; hote_id: string; switch_id: string; nom: string; etat: string; vcpu: number; memoire_mo: number; disque_go: number; image: string; adresse_mac: string; adresse_ip: string | null; port_ovs: string | null; statut_sync: string; version: number; switch_nom?: string; dpid?: string };
async function selectRows<T extends object>(sql: string, replacements: Record<string, unknown> = {}): Promise<T[]> {
  return sequelize.query<T>(sql, { replacements, type: QueryTypes.SELECT });
}
function decoded<T>(value: T | string | null): T | null { return value === null ? null : typeof value === 'string' ? JSON.parse(value) as T : value; }
const ACTIVE_SQL = ACTIVE_STATUSES.map((status) => `'${status}'`).join(',');
/** RG8 : opération active qui touche déjà une des machines (opération directe ou modèle de politique). */
async function activeOperationOnMachines(ids: string[]): Promise<string | undefined> {
  if (!ids.length) return undefined;
  const [row] = await selectRows<{ id: string }>(
    `SELECT id FROM operations WHERE statut IN (${ACTIVE_SQL}) AND ((cible_type='machines' AND cible_id IN (:ids)) OR (type='appliquer_modele' AND JSON_OVERLAPS(JSON_EXTRACT(parametres,'$.machine_ids'), CAST(:json AS JSON)))) LIMIT 1`,
    { ids, json: JSON.stringify(ids) },
  );
  return row?.id;
}
function validIdempotency(req: Request): string | undefined { const key = req.get('Idempotency-Key'); return key && /^[A-Za-z0-9._:-]{8,80}$/.test(key) ? key : undefined; }
async function queueOperation(input: { id?: string; type: string; targetType: string; targetId: string; user: User; params: Record<string, unknown>; snapshot?: unknown; idempotencyKey: string; parentId?: string; transaction?: Transaction }): Promise<{ id: string; duplicate: boolean }> {
  const existing = await sequelize.query<{ id: string; parametres: unknown }>('SELECT id,parametres FROM operations WHERE auteur_id=:author AND cle_idempotence=:key LIMIT 1', { replacements: { author: input.user.id, key: input.idempotencyKey }, type: QueryTypes.SELECT, ...(input.transaction ? { transaction: input.transaction } : {}) });
  if (existing[0]) return { id: existing[0].id, duplicate: true };
  const id = input.id ?? randomUUID();
  await sequelize.query(
    `INSERT INTO operations (id,type,cible_type,cible_id,parametres,etat_precedent,etapes,statut,erreur,auteur_id,operation_parente_id,cle_idempotence,debut)
     VALUES (:id,:type,:targetType,:targetId,:params,:snapshot,JSON_ARRAY(),'en_attente',NULL,:author,:parent,:key,NOW(3))`,
    { replacements: { id, type: input.type, targetType: input.targetType, targetId: input.targetId, params: JSON.stringify(input.params), snapshot: input.snapshot === undefined ? null : JSON.stringify(input.snapshot), author: input.user.id, parent: input.parentId ?? null, key: input.idempotencyKey }, ...(input.transaction ? { transaction: input.transaction } : {}) },
  );
  if (!input.transaction) await publishOperation(id, input);
  return { id, duplicate: false };
}
async function publishOperation(id: string, input: { type: string; targetType: string; targetId: string; user: User }): Promise<void> {
  await appendAudit({ authorId: input.user.id, authorEmail: input.user.email, action: 'operation.created', targetType: input.targetType, targetId: input.targetId, operationId: id, after: { type: input.type, statut: 'en_attente' } });
  await publishSdnEvent({ type: 'operation.updated', minimum_role: 'operateur', data: { id, type: input.type, statut: 'en_attente', cible: { type: input.targetType, id: input.targetId } } });
  try { await operationsQueue.add('execute', { operationId: id }, { jobId: id, attempts: 1, removeOnComplete: 1000, removeOnFail: 1000 }); }
  catch (error) {
    await sequelize.query("UPDATE operations SET statut='echec', erreur=:error, fin=NOW(3) WHERE id=:id", { replacements: { id, error: JSON.stringify({ detail: error instanceof Error ? error.message : 'File indisponible.' }) } });
    throw error;
  }
}
function setSession(res: Response, user: User): void {
  const now = Math.floor(Date.now() / 1000); const maxAge = config.SESSION_ABSOLUTE_HOURS * 3600;
  const token = jwt.sign({ sub: user.id, role: user.role, tv: user.tokenVersion, iat: now, exp: now + Math.min(maxAge, config.JWT_TTL_MINUTES * 60), jti: randomBytes(16).toString('hex') }, privateKey, { algorithm: 'RS256' });
  const secure = config.COOKIE_SECURE === 'true' ? '; Secure' : '';
  res.append('Set-Cookie', `sdn_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.min(maxAge, config.JWT_TTL_MINUTES * 60)}${secure}`);
}

export async function authenticateSessionCookie(cookieHeader: string): Promise<{ user: User; expiresAt: number } | null> {
  try {
    const token = parseCookies(cookieHeader).sdn_session;
    if (!token) return null;
    const claims = jwt.verify(token, publicKey, { algorithms: ['RS256'] }) as SessionClaims;
    const user = await User.findByPk(claims.sub);
    if (!user || user.etat !== 'actif' || user.tokenVersion !== claims.tv || user.doitChangerMotDePasse) return null;
    return { user, expiresAt: Number(claims.exp ?? 0) * 1000 };
  } catch { return null; }
}

const api = express.Router();
api.get('/health', (_req, res) => res.json({ status: 'ok' }));
api.get('/ready', async (_req, res) => {
  try { await User.sequelize?.authenticate(); const controller = await controllerClient.request('/health'); const infra = await infraClient.request('/health'); res.json({ status: 'ready', database: 'ok', controller: 'ok', infra: 'ok', mode: config.INFRA_MODE, details: { controller, infra } }); }
  catch { res.status(503).json({ status: 'not_ready' }); }
});
api.get('/version', (_req, res) => res.json({ name: 'sdn-platform-api', version: '0.1.0' }));
api.get('/auth/csrf', (_req, res) => { const value = randomBytes(32).toString('hex'); const secure = config.COOKIE_SECURE === 'true' ? '; Secure' : ''; res.append('Set-Cookie', `sdn_csrf=${value}; SameSite=Strict; Path=/${secure}`); res.json({ csrfToken: value }); });
const lockedMessage = (until: Date): string => `Compte verrouillé jusqu’au ${until.toISOString()}.`;
api.post('/auth/login', async (req, res) => {
  const parsed = loginSchema.safeParse(req.body); if (!parsed.success) return problem(res, 422, 'VALIDATION_FAILED', 'Vérifiez votre adresse et votre mot de passe.');
  const email = parsed.data.email.toLowerCase();
  const user = await User.findOne({ where: { email } });
  const audit = (action: string, result: 'succes' | 'refus', extra: Record<string, unknown> = {}): Promise<void> => appendAudit({ authorId: user?.id ?? null, authorEmail: email, action, targetType: 'utilisateur', targetId: user?.id ?? email, result, ip: req.ip ?? '', userAgent: req.get('user-agent') ?? '', ...extra });
  // RG1/CU1 : le verrou est vérifié AVANT le mot de passe. Pendant le blocage, la réponse est la même quel que soit le mot de passe.
  if (user && user.etat === 'actif' && user.verrouilleJusqua && user.verrouilleJusqua.getTime() > Date.now()) {
    try { await argon2.verify(user.motDePasseHash, parsed.data.password); } catch { /* temps constant : le résultat est ignoré */ }
    await audit('auth.login_blocked', 'refus');
    return problem(res, 423, 'AUTH_ACCOUNT_LOCKED', lockedMessage(user.verrouilleJusqua));
  }
  if (user && user.verrouilleJusqua && user.verrouilleJusqua.getTime() <= Date.now()) { user.tentativesEchec = 0; user.verrouilleJusqua = null; await user.save(); }
  const hash = user?.motDePasseHash ?? dummyPasswordHash;
  let valid = false; try { valid = await argon2.verify(hash, parsed.data.password); } catch { valid = false; }
  if (!user || user.etat !== 'actif' || !valid) {
    let locked = false;
    if (user && user.etat === 'actif') {
      user.tentativesEchec += 1;
      if (user.tentativesEchec >= config.LOGIN_MAX_FAILURES) { user.verrouilleJusqua = new Date(Date.now() + config.LOGIN_LOCK_MINUTES * 60_000); locked = true; }
      await user.save();
    }
    await audit('auth.login_failed', 'refus', locked ? { after: { verrouille_jusqua: user?.verrouilleJusqua?.toISOString() } } : {});
    if (locked && user?.verrouilleJusqua) return problem(res, 423, 'AUTH_ACCOUNT_LOCKED', lockedMessage(user.verrouilleJusqua));
    return problem(res, 401, 'AUTH_INVALID_CREDENTIALS', 'Adresse ou mot de passe incorrect.');
  }
  user.tentativesEchec = 0; user.verrouilleJusqua = null; user.derniereConnexion = new Date(); await user.save();
  await audit('auth.login', 'succes');
  setSession(res, user); return res.json({ user: userDto(user) });
});
api.get('/auth/me', (req, res) => res.json({ user: userDto(req.user as User) }));
api.post('/auth/logout', async (req, res) => { const user = req.user as User; user.tokenVersion += 1; await user.save(); await appendAudit({ authorId: user.id, authorEmail: user.email, action: 'auth.logout', targetType: 'utilisateur', targetId: user.id, ip: req.ip ?? '', userAgent: req.get('user-agent') ?? '' }); const secure = config.COOKIE_SECURE === 'true' ? '; Secure' : ''; res.append('Set-Cookie', `sdn_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`); res.json({ ok: true }); });
api.post('/auth/change-password', async (req, res) => {
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) return problem(res, 422, 'VALIDATION_FAILED', 'Le nouveau mot de passe doit contenir au moins 12 caractères.');
  const user = req.user as User; if (!await argon2.verify(user.motDePasseHash, parsed.data.currentPassword)) return problem(res, 422, 'AUTH_INVALID_CREDENTIALS', 'Mot de passe actuel incorrect.');
  user.motDePasseHash = await argon2.hash(parsed.data.newPassword, { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 }); user.doitChangerMotDePasse = false; user.tokenVersion += 1; await user.save();
  await appendAudit({ authorId: user.id, authorEmail: user.email, action: 'auth.password_changed', targetType: 'utilisateur', targetId: user.id });
  setSession(res, user); res.json({ user: userDto(user) });
});
api.get('/topology', async (_req, res) => {
  try {
    const [infra, observedSwitches, observedLinks, hosts, desiredSwitches, desiredMachines, desiredLinks] = await Promise.all([
      infraClient.request<{ bridges: Array<Record<string, unknown>>; vms: Array<Record<string, unknown>> }>('/inspect'),
      controllerClient.request<Array<Record<string, unknown>>>('/switches'), controllerClient.request<Array<Record<string, unknown>>>('/links'),
      selectRows<Record<string, unknown>>("SELECT id,nom,mode,etat,derniere_vue FROM hotes WHERE supprime_le IS NULL ORDER BY nom"),
      selectRows<Record<string, unknown>>("SELECT * FROM switches WHERE supprime_le IS NULL ORDER BY nom"),
      selectRows<DbMachine>("SELECT * FROM machines WHERE supprime_le IS NULL ORDER BY nom"),
      selectRows<Record<string, unknown>>("SELECT * FROM liens WHERE supprime_le IS NULL ORDER BY id"),
    ]);
    const bridgeByName = new Map(infra.bridges.map((bridge) => [String(bridge.name), bridge]));
    const actualVmById = new Map(infra.vms.map((vm) => [String(vm.id), vm]));
    const switchById = new Map(desiredSwitches.map((sw) => [String(sw.id), sw]));
    const switches = desiredSwitches.map((sw) => {
      const connected = observedSwitches.some((item) => item.dpid === sw.dpid && item.connected === true);
      const bridge = bridgeByName.get(String(sw.nom));
      return { id: sw.id, nom: sw.nom, dpid: sw.dpid, ui_position: sw.ui_position ?? null, etat: connected ? 'actif' : 'deconnecte', statut_sync: bridge ? sw.statut_sync : 'ecart', nombre_regles: 0, ports: bridge?.ports ?? [] };
    });
    const machines = desiredMachines.map((machine) => {
      const actual = actualVmById.get(machine.id);
      return { ...machine, ip: machine.adresse_ip, mac: machine.adresse_mac, switch_id: machine.switch_id, etat: actual?.state === 'running' ? 'demarree' : actual ? 'arretee' : machine.etat, statut_sync: actual ? machine.statut_sync : 'ecart', vcpu: machine.vcpu, memoire_mo: machine.memoire_mo };
    });
    const links = desiredLinks.map((link, index) => {
      const a = switchById.get(String(link.extremite_a_id)); const b = switchById.get(String(link.extremite_b_id));
      const observed = observedLinks.find((candidate) => {
        const from = candidate.src as { dpid?: string } | undefined; const to = candidate.dst as { dpid?: string } | undefined;
        return Boolean(a && b && ((from?.dpid === a.dpid && to?.dpid === b.dpid) || (from?.dpid === b.dpid && to?.dpid === a.dpid)));
      });
      return { id: link.id, type: link.type, etat: observed && (observed as { state?: string }).state === 'up' ? 'actif' : 'en_panne', statut_sync: observed ? link.statut_sync : 'ecart', src: observed ? (observed as { src: unknown }).src : { dpid: a?.dpid }, dst: observed ? (observed as { dst: unknown }).dst : { dpid: b?.dpid }, debit_mbps: 8.4, a_id: link.extremite_a_id, b_id: link.extremite_b_id, debit_max_mbps: link.debit_max_mbps ?? null, index };
    });
    const ecarts = [...switches, ...machines, ...links].filter((item) => item.statut_sync === 'ecart').map((item) => ({ cible_id: item.id, statut: 'ecart' }));
    res.json({ version: Date.now(), hotes: hosts, switches, machines, liens: links, ecarts });
  } catch (error) { res.status(503).json({ code: 'ADAPTER_UNAVAILABLE', detail: error instanceof Error ? error.message : 'Adaptateur indisponible.' }); }
});
api.get('/metrics/summary', async (_req, res) => {
  try {
    const [inspect, switches, flowCount, pending, history, alerts] = await Promise.all([
      infraClient.request<{ bridges: unknown[]; vms: Array<{ state: string }> }>('/inspect'), controllerClient.request<Array<{ connected: boolean }>>('/switches'),
      selectRows<{ total: number }>("SELECT COUNT(*) AS total FROM regles_flux WHERE etat='applique'"), selectRows<{ total: number }>("SELECT COUNT(*) AS total FROM operations WHERE statut IN ('en_attente','validation','application','verification','retour_arriere')"),
      readMetricHistory(60), readActiveAlerts(),
    ]);
    const latest = history.at(-1);
    const first = history[0];
    const trend = (start: number | undefined, end: number | undefined): number => start !== undefined && end !== undefined ? Number((((end - start) / Math.max(start, 1)) * 100).toFixed(1)) : 0;
    res.json({ machines_actives: inspect.vms.filter((vm) => vm.state === 'running').length, switches_connectes: switches.filter((item) => item.connected).length, regles_actives: flowCount[0]?.total ?? 0, alertes_ouvertes: alerts.length, operations_en_cours: pending[0]?.total ?? 0, debit_total_bps: latest?.debit_total_bps ?? 0, tendances: { machines: trend(first?.machines_actives, latest?.machines_actives), debit: trend(first?.debit_total_bps, latest?.debit_total_bps) } });
  } catch { res.status(503).json({ code: 'ADAPTER_UNAVAILABLE' }); }
});
const RETENTION_MINUTES = METRICS_RETENTION_HOURS * 60;
const historyQuery = z.object({ minutes: z.coerce.number().int().min(1).max(RETENTION_MINUTES).default(60) });
api.get('/metrics/history', async (req, res) => {
  const parsed = historyQuery.safeParse(req.query);
  if (!parsed.success) return problem(res, 422, 'VALIDATION_FAILED', `La fenêtre doit être comprise entre 1 et ${RETENTION_MINUTES} minutes (24 h).`);
  try { const items = await readMetricHistory(parsed.data.minutes); res.json({ items, total: items.length, retention_minutes: RETENTION_MINUTES }); }
  catch { res.status(503).json({ code: 'ADAPTER_UNAVAILABLE', detail: 'Historique de métriques indisponible.' }); }
});
api.get('/metrics', async (req, res) => {
  const parsed = historyQuery.safeParse(req.query);
  if (!parsed.success) return problem(res, 422, 'VALIDATION_FAILED', `La fenêtre doit être comprise entre 1 et ${RETENTION_MINUTES} minutes (24 h).`);
  try {
    const items = await readMetricHistory(parsed.data.minutes);
    res.json({ items, total: items.length, fenetre_minutes: parsed.data.minutes, retention_minutes: RETENTION_MINUTES, dernier: items.at(-1) ?? null });
  } catch { res.status(503).json({ code: 'ADAPTER_UNAVAILABLE', detail: 'Historique de métriques indisponible.' }); }
});
const alertsQuery = z.object({ statut: z.enum(['ouverte', 'resolue', 'toutes']).default('ouverte'), limit: z.coerce.number().int().min(1).max(500).default(100) });
api.get('/alerts', async (req, res) => {
  const parsed = alertsQuery.safeParse(req.query);
  if (!parsed.success) return problem(res, 422, 'VALIDATION_FAILED', 'Filtre d’alertes invalide (statut : ouverte, resolue ou toutes).');
  try { const items = await listAlerts(parsed.data.statut, parsed.data.limit); res.json({ items, total: items.length }); }
  catch { res.status(503).json({ code: 'ADAPTER_UNAVAILABLE', detail: 'État des alertes indisponible.' }); }
});
api.get('/reconciliation', async (_req, res) => {
  try { res.json({ rapport: await readLastReport() }); }
  catch { res.status(503).json({ code: 'ADAPTER_UNAVAILABLE', detail: 'Rapport de réconciliation indisponible.' }); }
});
api.post('/reconciliation/run', async (req, res) => {
  try {
    const report = await runReconciliation();
    await appendAudit({ authorId: req.user?.id ?? null, authorEmail: req.user?.email ?? 'systeme@sdn.local', action: 'reconciliation.run', targetType: 'hotes', targetId: report.host_id, after: { report_id: report.id, ecarts: report.total } });
    return res.status(202).json({ status: 'terminee', rapport: report });
  } catch (error) { return res.status(503).json({ code: 'ADAPTER_UNAVAILABLE', detail: error instanceof Error ? error.message : 'Réconciliation indisponible.' }); }
});
api.post('/reconciliation/fix', async (req, res) => {
  const key = validIdempotency(req);
  if (!key) return problem(res, 422, 'VALIDATION_FAILED', 'L’en-tête Idempotency-Key est requis (8 à 80 caractères).');
  const report = await readLastReport();
  if (!report) return problem(res, 409, 'RECONCILIATION_NOT_RUN', 'Lancez une comparaison avant de demander une correction.');
  if (!report.total) return problem(res, 409, 'NO_DRIFT_FOUND', 'Aucun écart à corriger.');
  const [busyHost] = await selectRows<{ id: string }>(`SELECT id FROM operations WHERE type='reconcilier' AND cible_id=:host AND statut IN (${ACTIVE_SQL}) LIMIT 1`, { host: report.host_id });
  if (busyHost) return problem(res, 409, 'TARGET_BUSY', 'Une correction est déjà en cours sur cet hôte.', { operation_id: busyHost.id });
  const result = await queueOperation({ type: 'reconcilier', targetType: 'hotes', targetId: report.host_id, user: req.user!, params: { report_id: report.id }, idempotencyKey: key });
  return res.status(202).setHeader('Location', `/api/v1/operations/${result.id}`).json({ operation_id: result.id, status: 'en_attente', duplicate: result.duplicate });
});
api.get('/operations', async (_req, res) => {
  const items = await selectRows<DbOperation>('SELECT * FROM operations ORDER BY cree_le DESC LIMIT 100');
  res.json({ items: items.map((item) => ({ ...item, parametres: decoded(item.parametres), etat_precedent: decoded(item.etat_precedent), etapes: decoded(item.etapes), erreur: decoded(item.erreur) })), total: items.length });
});
api.get('/flows', async (_req, res) => {
  const items = await selectRows<Record<string, unknown>>('SELECT * FROM regles_flux WHERE etat<>\'supprime\' ORDER BY switch_id,priorite DESC,id');
  res.json({ items: items.map((item) => ({ ...item, criteres: decoded(item.criteres), actions: decoded(item.actions) })), total: items.length });
});
api.get('/policies/templates', (_req, res) => res.json({ items: [{ code: 'isolation', nom: 'Isolation', description: 'Bloque les échanges vers et depuis les machines sélectionnées.' }, { code: 'pare_feu_simple', nom: 'Pare-feu simple', description: 'Autorise ou bloque des protocoles et ports ciblés.' }, { code: 'limitation_debit', nom: 'Limitation de débit', description: 'Limite le débit entrant ou sortant.' }] }));

api.get(['/topology/machines', '/machines'], async (_req, res) => {
  const items = await selectRows<DbMachine>('SELECT m.*,s.nom AS switch_nom,s.dpid FROM machines m LEFT JOIN switches s ON s.id=m.switch_id WHERE m.supprime_le IS NULL ORDER BY m.nom');
  res.json({ items, total: items.length });
});
api.post(['/topology/machines', '/machines'], async (req, res) => {
  const parsed = createMachineSchema.safeParse(req.body);
  if (!parsed.success) return problem(res, 422, 'VALIDATION_FAILED', 'Les paramètres de la machine sont invalides.', { violations: parsed.error.issues });
  const key = validIdempotency(req); if (!key) return problem(res, 422, 'VALIDATION_FAILED', 'L’en-tête Idempotency-Key est requis (8 à 80 caractères).');
  const existing = await selectRows<{ id: string }>('SELECT id FROM operations WHERE auteur_id=:author AND cle_idempotence=:key LIMIT 1', { author: req.user?.id, key });
  if (existing[0]) return res.status(202).setHeader('Location', `/api/v1/operations/${existing[0].id}`).json({ operation_id: existing[0].id, status: 'en_attente', duplicate: true });
  const input = parsed.data; const id = randomUUID(); let mac = ''; const operationId = randomUUID(); let machineIp = '';
  try {
    await sequelize.transaction(async (transaction) => {
      const [host] = await sequelize.query<{ id: string }>('SELECT id FROM hotes WHERE id=:id AND supprime_le IS NULL LIMIT 1 FOR UPDATE', { replacements: { id: input.hote_id }, type: QueryTypes.SELECT, transaction });
      const [sw] = await sequelize.query<{ id: string; hote_id: string }>('SELECT id,hote_id FROM switches WHERE id=:id AND supprime_le IS NULL LIMIT 1', { replacements: { id: input.switch_id }, type: QueryTypes.SELECT, transaction });
      if (!host || !sw || sw.hote_id !== host.id) throw new Error('HOST_OR_SWITCH_NOT_FOUND');
      const [count] = await sequelize.query<{ total: number }>('SELECT COUNT(*) AS total FROM machines WHERE hote_id=:host AND supprime_le IS NULL', { replacements: { host: input.hote_id }, type: QueryTypes.SELECT, transaction });
      if ((count?.total ?? 0) >= config.MAX_MACHINES_PER_HOST) throw new Error('QUOTA_EXCEEDED');
      // Le verrou de ligne sur l'hôte (premier SELECT ci-dessus, FOR UPDATE) sérialise les attributions : le cliché de lecture n'est pris qu'après l'obtention du verrou.
      const addresses = await sequelize.query<{ adresse_ip: string | null }>('SELECT adresse_ip FROM machines WHERE hote_id=:host AND supprime_le IS NULL', { replacements: { host: input.hote_id }, type: QueryTypes.SELECT, transaction });
      const freeIp = pickFreeIp(addresses.map((item) => item.adresse_ip));
      if (!freeIp) throw new Error('QUOTA_EXCEEDED');
      machineIp = freeIp;
      const macs = await sequelize.query<{ adresse_mac: string }>('SELECT adresse_mac FROM machines', { type: QueryTypes.SELECT, transaction });
      mac = pickFreeMac(new Set(macs.map((item) => item.adresse_mac)));
      await sequelize.query(
        `INSERT INTO machines (id,hote_id,switch_id,nom,etat,vcpu,memoire_mo,disque_go,image,adresse_mac,adresse_ip,port_ovs,statut_sync)
         VALUES (:id,:host,:switch,:name,'creee',:vcpu,:memory,:disk,:image,:mac,:ip,:port,'a_appliquer')`,
        { replacements: { id, host: input.hote_id, switch: input.switch_id, name: input.nom, vcpu: input.vcpu, memory: input.memoire_mo, disk: input.disque_go, image: input.image, mac, ip: machineIp, port: `v-${input.nom}` }, transaction },
      );
      await sequelize.query(
        `INSERT INTO operations (id,type,cible_type,cible_id,parametres,etat_precedent,etapes,statut,erreur,auteur_id,cle_idempotence,debut)
         VALUES (:id,'creer_machine','machines',:target,:params,NULL,JSON_ARRAY(),'en_attente',NULL,:author,:key,NOW(3))`,
        { replacements: { id: operationId, target: id, params: JSON.stringify({ demarrer: true, switch_id: input.switch_id }), author: req.user?.id, key }, transaction },
      );
    });
  } catch (error) {
    if (error instanceof Error && error.message === 'QUOTA_EXCEEDED') return problem(res, 409, 'QUOTA_EXCEEDED', `La limite de ${config.MAX_MACHINES_PER_HOST} machines par hôte est atteinte.`);
    if (error instanceof Error && error.message === 'HOST_OR_SWITCH_NOT_FOUND') return problem(res, 422, 'VALIDATION_FAILED', 'Choisissez un hôte et un switch existants sur le même hôte.');
    const unique = uniqueViolation(error) ?? '';
    if (unique.includes('uq_machine_actif_ip') || unique.includes('adresse_mac')) return problem(res, 409, 'TARGET_BUSY', 'Une autre création a réservé la même adresse ; réessayez.');
    if (unique.includes('uq_machine_actif_nom')) return problem(res, 409, 'NAME_ALREADY_USED', 'Ce nom de machine est déjà utilisé sur cet hôte.');
    throw error;
  }
  const operationInput = { type: 'creer_machine', targetType: 'machines', targetId: id, user: req.user as User };
  await publishOperation(operationId, operationInput);
  await sequelize.query('UPDATE machines SET statut_sync=\'a_appliquer\' WHERE id=:id', { replacements: { id } });
  return res.status(202).setHeader('Location', `/api/v1/operations/${operationId}`).json({ operation_id: operationId, machine_id: id, status: 'en_attente' });
});
for (const [verb, path, opType] of [['start', '/start', 'demarrer_machine'], ['stop', '/stop', 'arreter_machine']] as const) {
  api.post([`/topology/machines/:id${path}`, `/machines/:id${path}`], async (req, res) => {
    const key = validIdempotency(req); if (!key) return problem(res, 422, 'VALIDATION_FAILED', 'L’en-tête Idempotency-Key est requis.');
    const machineId = typeof req.params.id === 'string' ? req.params.id : '';
    const machine = await selectRows<DbMachine>('SELECT * FROM machines WHERE id=:id AND supprime_le IS NULL LIMIT 1', { id: machineId });
    if (!machine[0]) return problem(res, 404, 'NOT_FOUND', 'Machine introuvable.');
    const duplicate = await selectRows<{ id: string }>('SELECT id FROM operations WHERE auteur_id=:author AND cle_idempotence=:key LIMIT 1', { author: req.user?.id, key });
    if (duplicate[0]) return res.status(202).setHeader('Location', `/api/v1/operations/${duplicate[0].id}`).json({ operation_id: duplicate[0].id, status: 'en_attente', duplicate: true });
    const busy = await activeOperationOnMachines([machineId]);
    if (busy) return problem(res, 409, 'TARGET_BUSY', 'Une opération est déjà en cours sur cette machine.', { operation_id: busy });
    const result = await queueOperation({ type: opType, targetType: 'machines', targetId: machineId, user: req.user as User, params: {}, snapshot: { etat: machine[0].etat }, idempotencyKey: key });
    return res.status(202).setHeader('Location', `/api/v1/operations/${result.id}`).json({ operation_id: result.id, status: 'en_attente', duplicate: result.duplicate, action: verb });
  });
}
registerTopologyRoutes(api, { problem, selectRows, queueOperation, validIdempotency, redis });

function normalizeRule(rule: RuleSpec): RuleSpec {
  const criteria = { ...rule.criteres };
  if ((criteria.ipv4_src || criteria.ipv4_dst || criteria.ip_proto !== undefined || criteria.tcp_src || criteria.tcp_dst || criteria.udp_src || criteria.udp_dst) && criteria.eth_type === undefined) criteria.eth_type = 0x0800;
  if ((criteria.tcp_src !== undefined || criteria.tcp_dst !== undefined) && criteria.ip_proto === undefined) criteria.ip_proto = 6;
  if ((criteria.udp_src !== undefined || criteria.udp_dst !== undefined) && criteria.ip_proto === undefined) criteria.ip_proto = 17;
  return { ...rule, criteres: criteria };
}
const protectedConfig = { cidrs: ['127.0.0.0/8', ...config.MANAGEMENT_CIDRS], ports: config.MANAGEMENT_PORTS };
api.post('/flows/preview', async (req, res) => {
  const parsed = ruleSchema.safeParse(req.body); if (!parsed.success) return problem(res, 422, 'VALIDATION_FAILED', 'La règle contient des critères ou actions invalides.', { violations: parsed.error.issues });
  const candidate = normalizeRule(parsed.data);
  if (!protectsManagement(candidate, protectedConfig)) return problem(res, 409, 'RULE_PROTECTED_MANAGEMENT', 'Cette règle pourrait couper l’accès de gestion.');
  const existingRows = await selectRows<FlowRowApi>("SELECT id,switch_id,nom,priorite,table_id,criteres,actions FROM regles_flux WHERE switch_id=:switch AND etat<>'supprime' AND statut_sync<>'erreur'", { switch: candidate.switch_id });
  const existing = existingRows.map((item) => ({ id: String(item.id), switch_id: item.switch_id, nom: item.nom, priorite: item.priorite, table_id: item.table_id, criteres: decoded(item.criteres) ?? {}, actions: decoded(item.actions) ?? [] } as RuleSpec));
  const conflicts = detectConflicts(candidate, existing);
  const violations = conflicts.filter((item) => item.severity === 'bloquant'); const warnings = conflicts.filter((item) => item.severity === 'avertissement');
  return res.json({ regle: candidate, violations, avertissements: warnings, requires_acknowledgement: warnings.length > 0 });
});

type FlowRowApi = { id: number; switch_id: string; nom: string; priorite: number; table_id: number; criteres: unknown; actions: unknown };
type PolicyMachine = { id: string; switch_id: string; adresse_mac: string; nom: string; etat: string };
async function policyPreview(parametres: { machines: string[]; mode: 'totale' | 'groupe' }): Promise<{ compiled: ReturnType<typeof compileIsolation>; impact: ReturnType<typeof computeImpact>; violations: Array<{ code: string; rules: string[] }> }> {
  const machines = await selectRows<PolicyMachine>('SELECT id,switch_id,adresse_mac,nom,etat FROM machines WHERE id IN (:ids) AND supprime_le IS NULL', { ids: parametres.machines });
  if (machines.length !== parametres.machines.length) throw new Error('MACHINE_NOT_FOUND');
  const compiled = compileIsolation(parametres, machines.map((item) => ({ id: item.id, switch_id: item.switch_id, mac: item.adresse_mac })));
  const networkMachines = await selectRows<PolicyMachine>('SELECT id,switch_id,adresse_mac,nom,etat FROM machines WHERE supprime_le IS NULL');
  const switches = await selectRows<{ id: string; statut_sync: string }>('SELECT id,statut_sync FROM switches WHERE supprime_le IS NULL');
  const links = await selectRows<{ extremite_a_id: string; extremite_b_id: string; etat: string }>("SELECT extremite_a_id,extremite_b_id,etat FROM liens WHERE supprime_le IS NULL AND type='switch_switch'");
  const flowRows = await selectRows<FlowRowApi>('SELECT id,switch_id,nom,priorite,table_id,criteres,actions FROM regles_flux WHERE etat<>\'supprime\'');
  const rules: RuleSpec[] = flowRows.map((item) => ({ id: String(item.id), switch_id: item.switch_id, nom: item.nom, priorite: item.priorite, table_id: item.table_id, criteres: decoded(item.criteres) ?? {}, actions: decoded(item.actions) ?? [] } as RuleSpec));
  const model: NetworkModel = {
    machines: networkMachines.map((item) => ({ id: item.id, mac: item.adresse_mac, switch_id: item.switch_id, etat: item.etat === 'demarree' ? 'demarree' : 'arretee' })),
    switches: switches.map((item) => ({ id: item.id, etat: item.statut_sync === 'applique' ? 'actif' : 'deconnecte' })),
    liens: links.map((item) => ({ a: item.extremite_a_id, b: item.extremite_b_id, etat: item.etat === 'actif' ? 'actif' : 'en_panne' })), regles: rules,
  };
  const after: NetworkModel = { ...model, regles: [...rules, ...compiled.regles] };
  const violations = compiled.regles.filter((rule) => !protectsManagement(rule, protectedConfig)).map((rule) => ({ code: 'RULE_PROTECTED_MANAGEMENT', rules: [rule.nom] }));
  return { compiled, impact: computeImpact(model, after), violations };
}
api.post('/policies/preview', async (req, res) => {
  const parsed = policyRequestSchema.safeParse(req.body); if (!parsed.success) return problem(res, 422, 'VALIDATION_FAILED', 'Les paramètres du modèle sont invalides.', { violations: parsed.error.issues });
  try {
    const result = await policyPreview(parsed.data.parametres);
    res.json({ code: parsed.data.code, regles: result.compiled.regles, meters: result.compiled.meters, impact: result.impact, violations: result.violations, avertissements: [], requires_acknowledgement: false });
  } catch (error) { if (error instanceof Error && error.message === 'MACHINE_NOT_FOUND') return problem(res, 404, 'NOT_FOUND', 'Une machine sélectionnée est introuvable.'); throw error; }
});
api.post('/policies/apply', async (req, res) => {
  const parsed = policyRequestSchema.safeParse(req.body); if (!parsed.success) return problem(res, 422, 'VALIDATION_FAILED', 'Les paramètres du modèle sont invalides.', { violations: parsed.error.issues });
  const key = validIdempotency(req); if (!key) return problem(res, 422, 'VALIDATION_FAILED', 'L’en-tête Idempotency-Key est requis.');
  const duplicate = await selectRows<{ id: string }>('SELECT id FROM operations WHERE auteur_id=:author AND cle_idempotence=:key LIMIT 1', { author: req.user?.id, key });
  if (duplicate[0]) return res.status(202).setHeader('Location', `/api/v1/operations/${duplicate[0].id}`).json({ operation_id: duplicate[0].id, status: 'en_attente', duplicate: true });
  const busy = await activeOperationOnMachines(parsed.data.parametres.machines);
  if (busy) return problem(res, 409, 'TARGET_BUSY', 'Une opération est déjà en cours sur une des machines choisies.', { operation_id: busy });
  const preview = await policyPreview(parsed.data.parametres);
  if (preview.violations.length) return problem(res, 409, 'RULE_PROTECTED_MANAGEMENT', 'Le modèle contient une règle interdite.', { violations: preview.violations });
  const instanceId = randomUUID(); const operationId = randomUUID(); const flowIds: number[] = [];
  await sequelize.transaction(async (transaction) => {
    for (const rule of preview.compiled.regles) {
      await sequelize.query(
        `INSERT INTO regles_flux (switch_id,nom,priorite,table_id,criteres,actions,source,modele_id,instance_politique_id,etat,statut_sync,cree_par)
         VALUES (:switch,:name,:priority,:tableId,:criteria,:actions,'modele',NULL,:instance,'brouillon','a_appliquer',:author)`,
        { replacements: { switch: rule.switch_id, name: rule.nom, priority: rule.priorite, tableId: rule.table_id, criteria: JSON.stringify(rule.criteres), actions: JSON.stringify(rule.actions), instance: instanceId, author: req.user?.id }, transaction },
      );
      const [inserted] = await sequelize.query<{ id: number }>('SELECT LAST_INSERT_ID() AS id', { type: QueryTypes.SELECT, transaction });
      if (inserted) flowIds.push(inserted.id);
    }
    await sequelize.query(
      `INSERT INTO operations (id,type,cible_type,cible_id,parametres,etat_precedent,etapes,statut,erreur,auteur_id,cle_idempotence,debut)
       VALUES (:id,'appliquer_modele','policies',:target,:params,:snapshot,JSON_ARRAY(),'en_attente',NULL,:author,:key,NOW(3))`,
      { replacements: { id: operationId, target: instanceId, params: JSON.stringify({ instance_id: instanceId, code: 'isolation', flow_ids: flowIds, machine_ids: parsed.data.parametres.machines, mode: parsed.data.parametres.mode }), snapshot: JSON.stringify({ impact: preview.impact }), author: req.user?.id, key }, transaction },
    );
  });
  await publishOperation(operationId, { type: 'appliquer_modele', targetType: 'policies', targetId: instanceId, user: req.user as User });
  return res.status(202).setHeader('Location', `/api/v1/operations/${operationId}`).json({ operation_id: operationId, instance_id: instanceId, status: 'en_attente', impact: preview.impact });
});

api.get('/connectivity/probe', async (req, res) => {
  const src = String(req.query.src ?? ''); const dst = String(req.query.dst ?? '');
  const machines = await selectRows<{ id: string; nom: string }>('SELECT id,nom FROM machines WHERE supprime_le IS NULL AND (id IN (:src,:dst) OR nom IN (:src,:dst))', { src, dst });
  const source = machines.find((item) => item.id === src || item.nom === src); const destination = machines.find((item) => item.id === dst || item.nom === dst);
  if (!source || !destination) return problem(res, 404, 'NOT_FOUND', 'Machine source ou destination introuvable.');
  const result = await simulatorClient.request<Record<string, unknown>>(`/sim/probe?src=${encodeURIComponent(source.id)}&dst=${encodeURIComponent(destination.id)}${req.query.proto ? `&proto=${encodeURIComponent(String(req.query.proto))}` : ''}${req.query.port ? `&port=${encodeURIComponent(String(req.query.port))}` : ''}`);
  res.json(result);
});

const simulatorFaultSchema = z.object({
  kind: z.enum(['latency', 'fail_next', 'fail_endpoint', 'partition', 'switch_disconnect', 'link_down', 'controller_restart', 'drift_remove_flow', 'drift_add_foreign_flow', 'vm_crash']),
  params: z.record(z.string(), z.unknown()).default({}),
}).strict();
api.post('/simulator/faults', async (req, res) => {
  if (config.INFRA_MODE !== 'simulated') return problem(res, 404, 'NOT_FOUND', 'L’injection de pannes n’existe qu’en mode simulé.');
  const parsed = simulatorFaultSchema.safeParse(req.body);
  if (!parsed.success) return problem(res, 422, 'VALIDATION_FAILED', 'Le scénario de panne est invalide.', { violations: parsed.error.issues });
  const result = await simulatorClient.request<Record<string, unknown>>('/sim/faults', { method: 'POST', body: JSON.stringify(parsed.data) });
  res.status(201).json(result);
});
api.delete('/simulator/faults/:id', async (req, res) => {
  if (config.INFRA_MODE !== 'simulated') return problem(res, 404, 'NOT_FOUND', 'L’injection de pannes n’existe qu’en mode simulé.');
  if (config.INFRA_MODE !== 'simulated') return problem(res, 409, 'VALIDATION_FAILED', 'L’injection de pannes est disponible uniquement en mode simulé.');
  await simulatorClient.request(`/sim/faults/${encodeURIComponent(String(req.params.id))}`, { method: 'DELETE' });
  res.status(204).end();
});

api.get('/users', async (_req, res) => {
  const items = await User.findAll({ attributes: ['id', 'nom', 'email', 'role', 'etat', 'derniereConnexion', 'doitChangerMotDePasse'], order: [['nom', 'ASC']] });
  res.json({ items: items.map((item) => ({ id: item.id, nom: item.nom, email: item.email, role: item.role, etat: item.etat, derniere_connexion: item.derniereConnexion, doit_changer_mot_de_passe: item.doitChangerMotDePasse })), total: items.length });
});
api.post('/users', async (req, res) => {
  const parsed = createUserSchema.safeParse(req.body);
  if (!parsed.success) return problem(res, 422, 'VALIDATION_FAILED', 'Les informations du compte sont invalides.', { violations: parsed.error.issues });
  const initialPassword = randomBytes(24).toString('base64url'); const user = req.user as User;
  try {
    const created = await User.create({ nom: parsed.data.nom, email: parsed.data.email.toLowerCase(), role: parsed.data.role, etat: 'actif', motDePasseHash: await argon2.hash(initialPassword, { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 }), tentativesEchec: 0, tokenVersion: 1, doitChangerMotDePasse: true });
    await appendAudit({ authorId: user.id, authorEmail: user.email, action: 'user.created', targetType: 'utilisateur', targetId: created.id, after: { email: created.email, role: created.role } });
    return res.status(201).json({ user: userDto(created), mot_de_passe_initial: initialPassword });
  } catch (error) { if (error instanceof Error && /Duplicate entry/.test(error.message)) return problem(res, 409, 'NAME_ALREADY_USED', 'Cette adresse e-mail est déjà utilisée.'); throw error; }
});
api.patch('/users/:id', async (req, res) => {
  const parsed = updateUserSchema.safeParse(req.body);
  if (!parsed.success) return problem(res, 422, 'VALIDATION_FAILED', 'La mise à jour du compte est invalide.', { violations: parsed.error.issues });
  const targetId = typeof req.params.id === 'string' ? req.params.id : '';
  const target = await User.findByPk(targetId);
  if (!target) return problem(res, 404, 'NOT_FOUND', 'Compte introuvable.');
  if (target.role === 'administrateur' && target.etat === 'actif' && (parsed.data.role !== undefined && parsed.data.role !== 'administrateur' || parsed.data.etat === 'desactive')) {
    if (await User.count({ where: { role: 'administrateur', etat: 'actif' } }) <= 1) return problem(res, 409, 'LAST_ADMIN', 'La plateforme doit conserver au moins un administrateur actif.');
  }
  const before = { role: target.role, etat: target.etat };
  if (parsed.data.role !== undefined) target.role = parsed.data.role;
  if (parsed.data.etat !== undefined) { target.etat = parsed.data.etat; target.tokenVersion += 1; }
  await target.save();
  const actor = req.user as User;
  await appendAudit({ authorId: actor.id, authorEmail: actor.email, action: 'user.updated', targetType: 'utilisateur', targetId: target.id, before, after: { role: target.role, etat: target.etat } });
  return res.json({ user: userDto(target), etat: target.etat });
});

api.get('/operations/:id', async (req, res) => {
  const [item] = await selectRows<DbOperation>('SELECT * FROM operations WHERE id=:id LIMIT 1', { id: req.params.id });
  if (!item) return problem(res, 404, 'NOT_FOUND', 'Opération introuvable.');
  res.json({ ...item, parametres: decoded(item.parametres), etat_precedent: decoded(item.etat_precedent), etapes: decoded(item.etapes), erreur: decoded(item.erreur) });
});
api.get('/operations/:id/rollback-preview', async (req, res) => {
  const [item] = await selectRows<DbOperation>('SELECT * FROM operations WHERE id=:id LIMIT 1', { id: req.params.id });
  if (!item) return problem(res, 404, 'NOT_FOUND', 'Opération introuvable.');
  if (item.statut !== 'appliquee' || item.annulee_par_id) return problem(res, 409, 'OPERATION_NOT_ROLLBACKABLE', 'Cette opération ne peut pas être annulée.');
  if (item.type !== 'appliquer_modele') return problem(res, 409, 'OPERATION_NOT_ROLLBACKABLE', 'Le retour arrière de ce type d’opération n’est pas disponible.');
  const params = decoded(item.parametres) as { instance_id?: string } | null;
  const flows = await selectRows<{ id: number; nom: string }>('SELECT id,nom FROM regles_flux WHERE instance_politique_id=:instance AND etat<>\'supprime\'', { instance: params?.instance_id });
  res.json({ operation_id: item.id, plan: flows.map((flow) => ({ action: 'supprimer_flux', nom: flow.nom })), dependantes: [], cascade_requise: false });
});
api.post('/operations/:id/rollback', async (req, res) => {
  const [original] = await selectRows<DbOperation>('SELECT * FROM operations WHERE id=:id LIMIT 1', { id: req.params.id });
  if (!original) return problem(res, 404, 'NOT_FOUND', 'Opération introuvable.');
  if (original.statut !== 'appliquee' || original.annulee_par_id || original.type !== 'appliquer_modele') return problem(res, 409, 'OPERATION_NOT_ROLLBACKABLE', 'Cette opération ne peut pas être annulée.');
  const key = validIdempotency(req); if (!key) return problem(res, 422, 'VALIDATION_FAILED', 'L’en-tête Idempotency-Key est requis.');
  const duplicate = await selectRows<{ id: string }>('SELECT id FROM operations WHERE auteur_id=:author AND cle_idempotence=:key LIMIT 1', { author: req.user?.id, key });
  if (duplicate[0]) return res.status(202).setHeader('Location', `/api/v1/operations/${duplicate[0].id}`).json({ operation_id: duplicate[0].id, status: 'en_attente', duplicate: true });
  const pendingRollback = await selectRows<{ id: string }>("SELECT id FROM operations WHERE operation_parente_id=:id AND type='annuler' AND statut IN ('en_attente','validation','application','verification','retour_arriere') LIMIT 1", { id: original.id });
  if (pendingRollback[0]) return problem(res, 409, 'TARGET_BUSY', 'Un retour arrière est déjà en cours.', { operation_id: pendingRollback[0].id });
  const rollbackId = randomUUID();
  const operationInput = { type: 'annuler', targetType: original.cible_type, targetId: original.cible_id, user: req.user as User };
  await sequelize.query(
    `INSERT INTO operations (id,type,cible_type,cible_id,parametres,etat_precedent,etapes,statut,erreur,auteur_id,operation_parente_id,cle_idempotence,debut)
     VALUES (:id,'annuler',:targetType,:targetId,:params,NULL,JSON_ARRAY(),'en_attente',NULL,:author,:parent,:key,NOW(3))`,
    { replacements: { id: rollbackId, targetType: original.cible_type, targetId: original.cible_id, params: JSON.stringify({ operation_id: original.id }), author: req.user?.id, parent: original.id, key } },
  );
  await publishOperation(rollbackId, operationInput);
  return res.status(202).setHeader('Location', `/api/v1/operations/${rollbackId}`).json({ operation_id: rollbackId, status: 'en_attente' });
});

api.get('/audit', async (req, res) => {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 100)));
  res.json({ items: await listAudit(limit) });
});
api.get('/audit/verify', async (_req, res) => res.json(await verifyAuditChain()));
app.use('/api/v1', api);
app.use((_req, res) => problem(res, 404, 'NOT_FOUND', 'Cette route n’existe pas.'));
app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const known = error as { type?: string; status?: number };
  if (known.type === 'entity.parse.failed') { problem(res, 400, 'VALIDATION_FAILED', 'Le corps de la requête n’est pas un JSON valide.'); return; }
  if (known.type === 'entity.too.large') { problem(res, 413, 'VALIDATION_FAILED', 'Le corps de la requête est trop volumineux.'); return; }
  process.stderr.write(`request=${res.getHeader('X-Request-Id')} error=${error instanceof Error ? `${error.name}: ${error.message.slice(0, 200)}` : 'unknown'}\n`);
  problem(res, 500, 'INTERNAL', 'Une erreur inattendue est survenue.');
});
export const declaredRouteKeys = (): string[] => expressRouteKeys(api as unknown as Parameters<typeof expressRouteKeys>[0]);
export { app, redis, api };
