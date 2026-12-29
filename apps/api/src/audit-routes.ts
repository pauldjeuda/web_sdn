import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import {
  appendAudit,
  exportAudit,
  listAudit,
  verifyAuditChain,
  verifyRange,
  type AuditFilters,
} from './audit.js';
import { exportKey, signExport, toCsv, toJson, verifyExport } from './audit-export.js';
import type { User } from './db.js';

type Deps = {
  problem: (
    res: Response,
    status: number,
    code: string,
    detail: string,
    extra?: Record<string, unknown>,
  ) => Response;
  privateKey: string;
};
const EXPORT_MAX = 10_000;
const date = z
  .string()
  .refine((value) => !Number.isNaN(Date.parse(value)), 'Date invalide (format ISO 8601).');
const filterShape = {
  auteur: z.string().trim().min(1).max(190).optional(),
  action: z.string().trim().min(1).max(80).optional(),
  resultat: z.enum(['succes', 'echec', 'refus']).optional(),
  cible_type: z.string().trim().min(1).max(40).optional(),
  cible_id: z.string().trim().min(1).max(40).optional(),
  operation_id: z.uuid().optional(),
  depuis: date.optional(),
  jusqua: date.optional(),
};
const listQuery = z
  .object({
    ...filterShape,
    limit: z.coerce.number().int().min(1).max(200).default(100),
    avant_id: z.coerce.number().int().min(1).optional(),
  })
  .strict();
const exportQuery = z
  .object({ ...filterShape, format: z.enum(['csv', 'json']).default('csv') })
  .strict();
const verifyBody = z
  .object({
    contenu: z.string().min(1).max(12_000_000),
    signature: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();
const clean = <T extends object>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;

export function registerAuditRoutes(api: Router, { problem, privateKey }: Deps): void {
  const key = exportKey(privateKey);
  api.get('/audit', async (req: Request, res: Response) => {
    const parsed = listQuery.safeParse(req.query);
    if (!parsed.success)
      return problem(res, 422, 'VALIDATION_FAILED', 'Filtres du journal invalides.', {
        violations: parsed.error.issues,
      });
    const { limit, ...filters } = parsed.data;
    return res.json(await listAudit(limit, clean(filters) as AuditFilters));
  });
  api.get('/audit/verify', async (_req, res) => res.json(await verifyAuditChain()));
  api.get('/audit/export', async (req: Request, res: Response) => {
    const parsed = exportQuery.safeParse(req.query);
    if (!parsed.success)
      return problem(
        res,
        422,
        'VALIDATION_FAILED',
        'Paramètres d’export invalides (format : csv ou json).',
        { violations: parsed.error.issues },
      );
    const { format, ...filters } = parsed.data;
    const active = clean(filters) as AuditFilters;
    const rows = await exportAudit(active, EXPORT_MAX);
    // La chaîne est vérifiée côté serveur sur toute la plage couverte par l'export (même filtré), à partir de l'empreinte qui précède la première entrée.
    const chain = rows.length
      ? await verifyRange(rows[0]!.id, rows.at(-1)!.id)
      : { valide: true, total: 0 };
    const body =
      format === 'csv'
        ? toCsv(rows)
        : toJson(rows, {
            genere_le: new Date().toISOString(),
            total: rows.length,
            premiere_id: rows[0] ? Number(rows[0].id) : null,
            derniere_id: rows.at(-1) ? Number(rows.at(-1)!.id) : null,
            chaine: {
              valide: chain.valide,
              ...(chain.invalide_a ? { invalide_a: chain.invalide_a } : {}),
            },
            filtres: active,
          });
    const actor = req.user as User;
    await appendAudit({
      authorId: actor.id,
      authorEmail: actor.email,
      action: 'audit.export',
      targetType: 'journal',
      targetId: 'journal',
      after: { format, total: rows.length, filtres: active },
      ip: req.ip ?? '',
      userAgent: req.get('user-agent') ?? '',
    });
    res.setHeader(
      'Content-Type',
      format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
    );
    res.setHeader('Content-Disposition', `attachment; filename="journal-audit.${format}"`);
    res.setHeader('X-Audit-Signature', signExport(key, body));
    res.setHeader('X-Audit-Signature-Algorithm', 'HMAC-SHA256');
    res.setHeader('X-Audit-Total', String(rows.length));
    res.setHeader('Cache-Control', 'no-store');
    return res.send(body);
  });
  api.post('/audit/export/verify', async (req: Request, res: Response) => {
    const parsed = verifyBody.safeParse(req.body);
    if (!parsed.success)
      return problem(
        res,
        422,
        'VALIDATION_FAILED',
        'Fournissez le contenu exporté et sa signature (64 caractères hexadécimaux).',
      );
    return res.json({ valide: verifyExport(key, parsed.data.contenu, parsed.data.signature) });
  });
}
