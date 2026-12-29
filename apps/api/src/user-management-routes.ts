import { randomBytes } from 'node:crypto';
import argon2 from 'argon2';
import type { Response, Router } from 'express';
import { createUserSchema, updateUserSchema } from '@sdn/shared';
import { removesLastAdmin } from './account-rules.js';
import { appendAudit } from './audit.js';
import { User } from './db.js';
import type { Problem } from './route-types.js';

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
export function registerUserManagementRoutes(api: Router, deps: Deps): void {
  const { problem, userDto } = deps;
  api.get('/users', async (_req, res) => {
    const items = await User.findAll({
      where: { etat: ['actif', 'desactive'] },
      attributes: [
        'id',
        'nom',
        'email',
        'role',
        'etat',
        'derniereConnexion',
        'doitChangerMotDePasse',
      ],
      order: [['nom', 'ASC']],
    });
    res.json({
      items: items.map((item) => ({
        id: item.id,
        nom: item.nom,
        email: item.email,
        role: item.role,
        etat: item.etat,
        derniere_connexion: item.derniereConnexion,
        doit_changer_mot_de_passe: item.doitChangerMotDePasse,
      })),
      total: items.length,
    });
  });
  api.post('/users', async (req, res) => {
    const parsed = createUserSchema.safeParse(req.body);
    if (!parsed.success)
      return problem(res, 422, 'VALIDATION_FAILED', 'Les informations du compte sont invalides.', {
        violations: parsed.error.issues,
      });
    const initialPassword = randomBytes(24).toString('base64url');
    const user = req.user as User;
    try {
      const created = await User.create({
        nom: parsed.data.nom,
        email: parsed.data.email.toLowerCase(),
        role: parsed.data.role,
        etat: 'actif',
        motDePasseHash: await argon2.hash(initialPassword, {
          type: argon2.argon2id,
          memoryCost: 19_456,
          timeCost: 2,
          parallelism: 1,
        }),
        tentativesEchec: 0,
        tokenVersion: 1,
        doitChangerMotDePasse: true,
      });
      await appendAudit({
        authorId: user.id,
        authorEmail: user.email,
        action: 'user.created',
        targetType: 'utilisateur',
        targetId: created.id,
        after: { email: created.email, role: created.role },
      });
      return res
        .status(201)
        .json({ user: userDto(created), mot_de_passe_initial: initialPassword });
    } catch (error) {
      if (error instanceof Error && /Duplicate entry/.test(error.message))
        return problem(res, 409, 'NAME_ALREADY_USED', 'Cette adresse e-mail est déjà utilisée.');
      throw error;
    }
  });
  api.patch('/users/:id', async (req, res) => {
    const parsed = updateUserSchema.safeParse(req.body);
    if (!parsed.success)
      return problem(res, 422, 'VALIDATION_FAILED', 'La mise à jour du compte est invalide.', {
        violations: parsed.error.issues,
      });
    const targetId = typeof req.params.id === 'string' ? req.params.id : '';
    const target = await User.findByPk(targetId);
    if (!target || target.etat === 'supprime')
      return problem(res, 404, 'NOT_FOUND', 'Compte introuvable.');
    if (
      removesLastAdmin(
        target,
        parsed.data,
        await User.count({ where: { role: 'administrateur', etat: 'actif' } }),
      )
    )
      return problem(
        res,
        409,
        'LAST_ADMIN',
        'La plateforme doit conserver au moins un administrateur actif.',
      );
    const before = { role: target.role, etat: target.etat };
    if (parsed.data.role !== undefined) target.role = parsed.data.role;
    if (parsed.data.etat !== undefined) {
      target.etat = parsed.data.etat;
      target.tokenVersion += 1;
    }
    await target.save();
    const actor = req.user as User;
    await appendAudit({
      authorId: actor.id,
      authorEmail: actor.email,
      action: 'user.updated',
      targetType: 'utilisateur',
      targetId: target.id,
      before,
      after: { role: target.role, etat: target.etat },
    });
    return res.json({ user: userDto(target), etat: target.etat });
  });
}
