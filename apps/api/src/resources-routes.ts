import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import type { User } from './db.js';
import {
  installResources,
  lastTask,
  listResources,
  ResourceBusyError,
  ResourceNotFoundError,
  restartResource,
  type Actor,
  type TaskView,
} from './resources/service.js';

type Deps = {
  problem: (
    res: Response,
    status: number,
    code: string,
    detail: string,
    extra?: Record<string, unknown>,
  ) => Response;
};
const installBody = z
  .object({
    ids: z
      .array(z.string().regex(/^[a-z0-9-]{1,40}$/))
      .min(1)
      .max(30)
      .optional(),
  })
  .strict();

export function registerResourceRoutes(api: Router, { problem }: Deps): void {
  const actorOf = (req: Request): Actor => {
    const user = req.user as User;
    return { id: user.id, email: user.email };
  };
  const accept = async (res: Response, start: () => Promise<TaskView>): Promise<Response> => {
    try {
      return res.status(202).json({ tache: await start() });
    } catch (error) {
      if (error instanceof ResourceBusyError)
        return problem(res, 409, 'TARGET_BUSY', error.message);
      if (error instanceof ResourceNotFoundError)
        return problem(
          res,
          404,
          'NOT_FOUND',
          'Ressource inconnue du catalogue, ou sans service à redémarrer.',
        );
      throw error;
    }
  };
  api.get('/resources', async (_req, res) => {
    const [state, tache] = await Promise.all([listResources(), lastTask()]);
    return res.json({ ...state, tache });
  });
  api.post('/resources/install', async (req: Request, res: Response) => {
    const parsed = installBody.safeParse(req.body ?? {});
    if (!parsed.success)
      return problem(res, 422, 'VALIDATION_FAILED', 'Liste de ressources invalide.', {
        violations: parsed.error.issues,
      });
    return accept(res, () => installResources(parsed.data.ids, actorOf(req)));
  });
  api.post('/resources/:id/restart', async (req: Request, res: Response) =>
    accept(res, () => restartResource(String(req.params.id), actorOf(req))),
  );
}
