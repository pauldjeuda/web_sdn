import { randomBytes } from 'node:crypto';
import argon2 from 'argon2';
import type { Response, Router } from 'express';
import { changePasswordSchema, loginSchema } from '@sdn/shared';
import { appendAudit } from './audit.js';
import { config } from './config.js';
import { controllerClient, infraClient } from './integrations.js';
import { User } from './db.js';
import { refund } from './ratelimit.js';
import type { Redis } from 'ioredis';

type Deps = {
  problem: (
    res: Response,
    status: number,
    code: string,
    detail: string,
    extra?: Record<string, unknown>,
  ) => Response;
  redis: Redis;
  dummyPasswordHash: string;
  userDto: (user: User) => Record<string, unknown>;
  setSession: (res: Response, user: User) => void;
};

export function registerAuthRoutes(api: Router, deps: Deps): void {
  const { problem, redis, dummyPasswordHash, userDto, setSession } = deps;
  api.get('/health', (_req, res) => res.json({ status: 'ok' }));
  api.get('/ready', async (_req, res) => {
    try {
      await User.sequelize?.authenticate();
      const controller = await controllerClient.request('/health');
      const infra = await infraClient.request('/health');
      res.json({
        status: 'ready',
        database: 'ok',
        controller: 'ok',
        infra: 'ok',
        mode: config.INFRA_MODE,
        details: { controller, infra },
      });
    } catch {
      res.status(503).json({ status: 'not_ready' });
    }
  });
  api.get('/version', (_req, res) => res.json({ name: 'sdn-platform-api', version: '0.1.0' }));
  api.get('/auth/csrf', (_req, res) => {
    const value = randomBytes(32).toString('hex');
    const secure = config.COOKIE_SECURE === 'true' ? '; Secure' : '';
    res.append('Set-Cookie', `sdn_csrf=${value}; SameSite=Strict; Path=/${secure}`);
    res.json({ csrfToken: value });
  });
  const lockedMessage = (until: Date): string =>
    `Compte verrouillé jusqu’au ${until.toISOString()}.`;
  api.post('/auth/login', async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success)
      return problem(
        res,
        422,
        'VALIDATION_FAILED',
        'Vérifiez votre adresse et votre mot de passe.',
      );
    const email = parsed.data.email.toLowerCase();
    const user = await User.findOne({ where: { email } });
    const audit = (
      action: string,
      result: 'succes' | 'refus',
      extra: Record<string, unknown> = {},
    ): Promise<void> =>
      appendAudit({
        authorId: user?.id ?? null,
        authorEmail: email,
        action,
        targetType: 'utilisateur',
        targetId: user?.id ?? email,
        result,
        ip: req.ip ?? '',
        userAgent: req.get('user-agent') ?? '',
        ...extra,
      });
    // RG1/CU1 : le verrou est vérifié AVANT le mot de passe. Pendant le blocage, la réponse est la même quel que soit le mot de passe.
    if (
      user &&
      user.etat === 'actif' &&
      user.verrouilleJusqua &&
      user.verrouilleJusqua.getTime() > Date.now()
    ) {
      try {
        await argon2.verify(user.motDePasseHash, parsed.data.password);
      } catch {
        /* temps constant : le résultat est ignoré */
      }
      await audit('auth.login_blocked', 'refus');
      return problem(res, 423, 'AUTH_ACCOUNT_LOCKED', lockedMessage(user.verrouilleJusqua));
    }
    if (user && user.verrouilleJusqua && user.verrouilleJusqua.getTime() <= Date.now()) {
      user.tentativesEchec = 0;
      user.verrouilleJusqua = null;
      await user.save();
    }
    const hash = user?.motDePasseHash ?? dummyPasswordHash;
    let valid = false;
    try {
      valid = await argon2.verify(hash, parsed.data.password);
    } catch {
      valid = false;
    }
    if (!user || user.etat !== 'actif' || !valid) {
      let locked = false;
      if (user && user.etat === 'actif') {
        user.tentativesEchec += 1;
        if (user.tentativesEchec >= config.LOGIN_MAX_FAILURES) {
          user.verrouilleJusqua = new Date(Date.now() + config.LOGIN_LOCK_MINUTES * 60_000);
          locked = true;
        }
        await user.save();
      }
      await audit(
        'auth.login_failed',
        'refus',
        locked ? { after: { verrouille_jusqua: user?.verrouilleJusqua?.toISOString() } } : {},
      );
      if (locked && user?.verrouilleJusqua)
        return problem(res, 423, 'AUTH_ACCOUNT_LOCKED', lockedMessage(user.verrouilleJusqua));
      return problem(res, 401, 'AUTH_INVALID_CREDENTIALS', 'Adresse ou mot de passe incorrect.');
    }
    user.tentativesEchec = 0;
    user.verrouilleJusqua = null;
    user.derniereConnexion = new Date();
    await user.save();
    // Une connexion réussie ne compte pas : seules les tentatives infructueuses épuisent la fenêtre de limitation.
    for (const key of (res.locals.loginLimiterKeys as string[] | undefined) ?? [])
      await refund(redis, key);
    await audit('auth.login', 'succes');
    setSession(res, user);
    return res.json({ user: userDto(user) });
  });
  api.get('/auth/me', (req, res) => res.json({ user: userDto(req.user as User) }));
  api.post('/auth/logout', async (req, res) => {
    const user = req.user as User;
    user.tokenVersion += 1;
    await user.save();
    await appendAudit({
      authorId: user.id,
      authorEmail: user.email,
      action: 'auth.logout',
      targetType: 'utilisateur',
      targetId: user.id,
      ip: req.ip ?? '',
      userAgent: req.get('user-agent') ?? '',
    });
    const secure = config.COOKIE_SECURE === 'true' ? '; Secure' : '';
    res.append('Set-Cookie', `sdn_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`);
    res.json({ ok: true });
  });
  api.post('/auth/change-password', async (req, res) => {
    const parsed = changePasswordSchema.safeParse(req.body);
    if (!parsed.success)
      return problem(
        res,
        422,
        'VALIDATION_FAILED',
        'Le nouveau mot de passe doit contenir au moins 12 caractères.',
      );
    const user = req.user as User;
    if (!(await argon2.verify(user.motDePasseHash, parsed.data.currentPassword)))
      return problem(res, 422, 'AUTH_INVALID_CREDENTIALS', 'Mot de passe actuel incorrect.');
    user.motDePasseHash = await argon2.hash(parsed.data.newPassword, {
      type: argon2.argon2id,
      memoryCost: 19_456,
      timeCost: 2,
      parallelism: 1,
    });
    user.doitChangerMotDePasse = false;
    user.tokenVersion += 1;
    await user.save();
    await appendAudit({
      authorId: user.id,
      authorEmail: user.email,
      action: 'auth.password_changed',
      targetType: 'utilisateur',
      targetId: user.id,
    });
    setSession(res, user);
    res.json({ user: userDto(user) });
  });
}
