import argon2 from 'argon2';
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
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
  setSession: (res: Response, user: User) => unknown;
};
const adminBody = z
  .object({
    nom: z.string().trim().min(2).max(100),
    email: z.email().max(190),
    password: z.string().min(12).max(200),
  })
  .strict();

/** Vrai si la demande vient de la machine elle-même (nginx transmet l'adresse du client, l'API n'écoute que sur la boucle locale). */
export const isLocalAddress = (ip: string | undefined): boolean =>
  ip !== undefined && /^(::ffff:)?127\.\d{1,3}\.\d{1,3}\.\d{1,3}$|^::1$/.test(ip);

/**
 * Création du premier administrateur sans terminal. Deux garde-fous : aucun compte ne doit exister, et la demande doit venir
 * de l'hôte lui-même — sinon n'importe qui sur le réseau pourrait s'approprier une plateforme fraîchement installée.
 */
export function registerSetupRoutes(api: Router, { problem, userDto, setSession }: Deps): void {
  let creating = false;
  const pending = async (): Promise<boolean> => (await User.count()) === 0;
  api.get('/setup/status', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    return res.json({
      administrateur_a_creer: await pending(),
      depuis_hote: isLocalAddress(req.ip),
    });
  });
  api.post('/setup/admin', async (req: Request, res: Response) => {
    if (creating || !(await pending()))
      return problem(
        res,
        409,
        'SETUP_ALREADY_DONE',
        'La plateforme a déjà un administrateur : connectez-vous.',
      );
    if (!isLocalAddress(req.ip))
      return problem(
        res,
        403,
        'FORBIDDEN_ROLE',
        'Le premier administrateur se crée depuis l’hôte lui-même (https://localhost:8443).',
      );
    const parsed = adminBody.safeParse(req.body);
    if (!parsed.success)
      return problem(
        res,
        422,
        'VALIDATION_FAILED',
        'Indiquez un nom, une adresse valide et un mot de passe d’au moins 12 caractères.',
        { violations: parsed.error.issues.map(({ path, message }) => ({ path, message })) },
      );
    if (creating) return problem(res, 409, 'TARGET_BUSY', 'Création déjà en cours.');
    creating = true;
    try {
      if (!(await pending()))
        return problem(
          res,
          409,
          'SETUP_ALREADY_DONE',
          'La plateforme a déjà un administrateur : connectez-vous.',
        );
      const user = await User.create({
        nom: parsed.data.nom,
        email: parsed.data.email.toLowerCase(),
        role: 'administrateur',
        etat: 'actif',
        doitChangerMotDePasse: false,
        motDePasseHash: await argon2.hash(parsed.data.password, {
          type: argon2.argon2id,
          memoryCost: 19_456,
          timeCost: 2,
          parallelism: 1,
        }),
      } as never);
      await appendAudit({
        authorId: user.id,
        authorEmail: user.email,
        action: 'setup.admin_created',
        targetType: 'utilisateur',
        targetId: user.id,
        ip: req.ip ?? '',
        userAgent: req.get('user-agent') ?? '',
      });
      setSession(res, user);
      return res.status(201).json({ user: userDto(user) });
    } finally {
      creating = false;
    }
  });
}
