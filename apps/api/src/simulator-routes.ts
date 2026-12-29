import type { Response, Router } from 'express';
import { z } from 'zod';
import { config } from './config.js';
import { simulatorClient } from './integrations.js';
import type { Problem, SelectRows } from './route-types.js';

type Deps = {
  problem: Problem;
  selectRows: SelectRows;
};
export function registerSimulatorRoutes(api: Router, deps: Deps): void {
  const { problem, selectRows } = deps;
  api.get('/connectivity/probe', async (req, res) => {
    if (config.INFRA_MODE !== 'simulated')
      return problem(
        res,
        501,
        'NOT_IMPLEMENTED',
        'La sonde de connectivité n’est pas disponible en mode réel : seule la présence des flux est vérifiée.',
      );
    const src = String(req.query.src ?? '');
    const dst = String(req.query.dst ?? '');
    const machines = await selectRows<{ id: string; nom: string }>(
      'SELECT id,nom FROM machines WHERE supprime_le IS NULL AND (id IN (:src,:dst) OR nom IN (:src,:dst))',
      { src, dst },
    );
    const source = machines.find((item) => item.id === src || item.nom === src);
    const destination = machines.find((item) => item.id === dst || item.nom === dst);
    if (!source || !destination)
      return problem(res, 404, 'NOT_FOUND', 'Machine source ou destination introuvable.');
    const result = await simulatorClient.request<Record<string, unknown>>(
      `/sim/probe?src=${encodeURIComponent(source.id)}&dst=${encodeURIComponent(destination.id)}${req.query.proto ? `&proto=${encodeURIComponent(String(req.query.proto))}` : ''}${req.query.port ? `&port=${encodeURIComponent(String(req.query.port))}` : ''}`,
    );
    res.json(result);
  });

  const simulatorFaultSchema = z
    .object({
      kind: z.enum([
        'latency',
        'fail_next',
        'fail_endpoint',
        'partition',
        'switch_disconnect',
        'link_down',
        'controller_restart',
        'drift_remove_flow',
        'drift_add_foreign_flow',
        'drift_add_managed_flow',
        'drift_modify_flow',
        'drift_remove_vm',
        'drift_remove_bridge',
        'drift_remove_link',
        'vm_crash',
      ]),
      params: z.record(z.string(), z.unknown()).default({}),
    })
    .strict();
  api.post('/simulator/faults', async (req, res) => {
    if (config.INFRA_MODE !== 'simulated')
      return problem(res, 404, 'NOT_FOUND', 'L’injection de pannes n’existe qu’en mode simulé.');
    const parsed = simulatorFaultSchema.safeParse(req.body);
    if (!parsed.success)
      return problem(res, 422, 'VALIDATION_FAILED', 'Le scénario de panne est invalide.', {
        violations: parsed.error.issues,
      });
    const result = await simulatorClient.request<Record<string, unknown>>('/sim/faults', {
      method: 'POST',
      body: JSON.stringify(parsed.data),
    });
    res.status(201).json(result);
  });
  api.delete('/simulator/faults/:id', async (req, res) => {
    if (config.INFRA_MODE !== 'simulated')
      return problem(res, 404, 'NOT_FOUND', 'L’injection de pannes n’existe qu’en mode simulé.');
    if (config.INFRA_MODE !== 'simulated')
      return problem(
        res,
        409,
        'VALIDATION_FAILED',
        'L’injection de pannes est disponible uniquement en mode simulé.',
      );
    await simulatorClient.request(`/sim/faults/${encodeURIComponent(String(req.params.id))}`, {
      method: 'DELETE',
    });
    res.status(204).end();
  });
}
