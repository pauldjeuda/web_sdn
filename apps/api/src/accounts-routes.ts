import argon2 from 'argon2';
import { randomBytes } from 'node:crypto';
import type { Request, Response, Router } from 'express';
import { removesLastAdmin } from './account-rules.js';
import { appendAudit } from './audit.js';
import { User } from './db.js';

type Deps = {
  problem: (
    res: Response,
    status: number,
    code: string,
    detail: string,
    extra?: Record<string, unknown>,
  ) => Response;
  userDto: (user: User) => Record<string, unknown>;
};
const hashOptions = {
  type: argon2.argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;
const adminCount = (): Promise<number> =>
  User.count({ where: { role: 'administrateur', etat: 'actif' } });

export function registerAccountRoutes(api: Router, { problem, userDto }: Deps): void {
  /** Réinitialisation par un administrateur : nouveau mot de passe initial (affiché une seule fois), sessions révoquées, compte déverrouillé. */
  api.post('/users/:id/reset-password', async (req: Request, res: Response) => {
    const actor = req.user as User;
    const target = await User.findByPk(String(req.params.id));
    if (!target || target.etat === 'supprime')
      return problem(res, 404, 'NOT_FOUND', 'Compte introuvable.');
    if (target.id === actor.id)
      return problem(
        res,
        409,
        'SELF_ACTION_FORBIDDEN',
        'Utilisez « Changer le mot de passe » pour votre propre compte.',
      );
    if (target.etat !== 'actif')
      return problem(
        res,
        409,
        'ACCOUNT_DISABLED',
        'Réactivez le compte avant de réinitialiser son mot de passe.',
      );
    const initialPassword = randomBytes(24).toString('base64');
    target.motDePasseHash = await argon2.hash(initialPassword, hashOptions);
    target.doitChangerMotDePasse = true;
    target.tokenVersion += 1;
    target.tentativesEchec = 0;
    target.verrouilleJusqua = null;
    await target.save();
    // Le mot de passe n'est jamais écrit dans le journal ni dans le cache d'idempotence.
    await appendAudit({
      authorId: actor.id,
      authorEmail: actor.email,
      action: 'user.password_reset',
      targetType: 'utilisateur',
      targetId: target.id,
      after: { email: target.email },
      ip: req.ip ?? '',
      userAgent: req.get('user-agent') ?? '',
    });
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ user: userDto(target), mot_de_passe_initial: initialPassword });
  });
  /** Suppression = anonymisation : le compte disparaît des listes et ne peut plus se connecter, l'historique (opérations, journal) reste cohérent. */
  api.delete('/users/:id', async (req: Request, res: Response) => {
    const actor = req.user as User;
    const target = await User.findByPk(String(req.params.id));
    if (!target || target.etat === 'supprime')
      return problem(res, 404, 'NOT_FOUND', 'Compte introuvable.');
    if (target.id === actor.id)
      return problem(
        res,
        409,
        'SELF_ACTION_FORBIDDEN',
        'Vous ne pouvez pas supprimer votre propre compte.',
      );
    if (removesLastAdmin(target, { etat: 'supprime' }, await adminCount()))
      return problem(
        res,
        409,
        'LAST_ADMIN',
        'La plateforme doit conserver au moins un administrateur actif.',
      );
    const before = { email: target.email, nom: target.nom, role: target.role, etat: target.etat };
    target.etat = 'supprime';
    target.nom = 'Compte supprimé';
    target.email = `supprime-${target.id}@supprime.invalid`;
    target.motDePasseHash = await argon2.hash(randomBytes(32).toString('hex'), hashOptions);
    target.tokenVersion += 1;
    target.doitChangerMotDePasse = false;
    target.verrouilleJusqua = null;
    target.tentativesEchec = 0;
    await target.save();
    await appendAudit({
      authorId: actor.id,
      authorEmail: actor.email,
      action: 'user.deleted',
      targetType: 'utilisateur',
      targetId: target.id,
      before,
      after: { etat: 'supprime' },
      ip: req.ip ?? '',
      userAgent: req.get('user-agent') ?? '',
    });
    return res.status(204).end();
  });
}
