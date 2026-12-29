/**
 * Génère packages/shared/openapi/api.yaml depuis le registre des routes (apps/api/src/access.ts).
 * Le fichier commité doit être identique à la sortie de ce script (vérifié par un test).
 *   npx tsx scripts/gen-openapi.ts          → écrit le fichier
 *   npx tsx scripts/gen-openapi.ts --stdout → affiche
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROUTES } from '../apps/api/src/access.js';

const ACCESS_RANK: Record<string, string> = {
  observateur: 'observateur',
  operateur: 'operateur',
  administrateur: 'administrateur',
};
export function buildOpenApi(): string {
  const lines: string[] = [
    'openapi: 3.1.0',
    'info:',
    '  title: Atelier SDN API',
    '  version: 0.1.0',
    '  description: Généré depuis apps/api/src/access.ts par scripts/gen-openapi.ts. Ne pas modifier à la main.',
    'servers:',
    '  - url: /api/v1',
    'components:',
    '  securitySchemes:',
    '    session: { type: apiKey, in: cookie, name: sdn_session }',
    '  schemas:',
    '    Probleme:',
    '      type: object',
    '      required: [code, detail]',
    '      properties:',
    '        code: { type: string }',
    '        detail: { type: string }',
    '        violations: { type: array, items: { type: object } }',
    'paths:',
  ];
  const byPath = new Map<string, (typeof ROUTES)[number][]>();
  for (const route of ROUTES) {
    const path = route.path.replace(/:([A-Za-z]+)/g, '{$1}');
    byPath.set(path, [...(byPath.get(path) ?? []), route]);
  }
  for (const [path, routes] of [...byPath].sort(([x], [y]) => x.localeCompare(y))) {
    lines.push(`  ${path}:`);
    for (const route of [...routes].sort((x, y) => x.method.localeCompare(y.method))) {
      lines.push(
        `    ${route.method.toLowerCase()}:`,
        `      summary: ${JSON.stringify(route.resume)}`,
      );
      lines.push(
        route.access === 'public' ? '      security: []' : '      security: [{ session: [] }]',
      );
      lines.push(
        `      x-role-minimal: ${ACCESS_RANK[route.access] ?? route.access}`,
        `      x-idempotent: ${route.idempotent === true}`,
      );
      const params = [...route.path.matchAll(/:([A-Za-z]+)/g)].map((m) => m[1]!);
      const needsKey = route.idempotent === true;
      if (params.length || needsKey) {
        lines.push('      parameters:');
        for (const name of params)
          lines.push(
            `        - { name: ${name}, in: path, required: true, schema: { type: string } }`,
          );
        if (needsKey)
          lines.push(
            '        - { name: Idempotency-Key, in: header, required: true, schema: { type: string, minLength: 8, maxLength: 80 } }',
          );
      }
      lines.push('      responses:', `        '${route.succes}': { description: Succès }`);
      if (route.access !== 'public')
        lines.push(
          "        '401': { description: Session absente ou expirée, content: { application/json: { schema: { $ref: '#/components/schemas/Probleme' } } } }",
          "        '403': { description: Rôle insuffisant, content: { application/json: { schema: { $ref: '#/components/schemas/Probleme' } } } }",
        );
      if (!['GET'].includes(route.method))
        lines.push(
          "        '422': { description: Saisie invalide ou Idempotency-Key absente, content: { application/json: { schema: { $ref: '#/components/schemas/Probleme' } } } }",
        );
      if (route.idempotent)
        lines.push(
          "        '409': { description: Élément verrouillé (TARGET_BUSY) ou requête identique en cours, content: { application/json: { schema: { $ref: '#/components/schemas/Probleme' } } } }",
        );
    }
  }
  return `${lines.join('\n')}\n`;
}
export function buildApiDoc(): string {
  const rows = ROUTES.map(
    (r) =>
      `| \`${r.method}\` | \`/api/v1${r.path}\` | ${r.access} | ${r.idempotent ? 'oui' : 'non'} | ${r.succes} | ${r.resume} |`,
  );
  return [
    '# API REST — référence des routes',
    '',
    '> Fichier **généré** par `npm run openapi` à partir de `apps/api/src/access.ts` (registre unique des routes). Ne pas modifier à la main.',
    '> Contrat OpenAPI : `packages/shared/openapi/api.yaml` (API), `controller.yaml` et `infra.yaml` (adaptateurs partagés par le simulateur et le mode réel).',
    '',
    '## Conventions',
    '',
    '- Base : `/api/v1`. Authentification par cookie de session HttpOnly ; les mutations exigent l’en-tête `X-CSRF-Token` (double soumission).',
    '- `Idempotency-Key` (8 à 80 caractères) est **obligatoire** sur les mutations marquées « oui » : une même clé avec le même corps rejoue la réponse d’origine (`Idempotent-Replayed: true`, mots de passe initiaux masqués) ; avec un corps différent → `422 IDEMPOTENCY_KEY_REUSED` ; requête identique encore en cours → `409 IDEMPOTENCY_IN_PROGRESS`.',
    '- Erreurs : `{ "code": "…", "detail": "…" }`. Codes courants : `UNAUTHENTICATED` 401, `FORBIDDEN_ROLE` 403, `VALIDATION_FAILED` 422, `TARGET_BUSY` 409 (RG8), `RULE_PROTECTED_MANAGEMENT` 409 (RG5), `ACCOUNT_LOCKED` 423.',
    '- Les opérations longues répondent `202` avec `operation_id` ; suivre `GET /operations/{id}` (statuts : `en_attente`, `validation`, `application`, `verification`, `appliquee`, `refusee`, `retour_arriere`, `annulee`, `echec`).',
    '- Rôle minimal : `observateur` < `operateur` < `administrateur`.',
    '',
    '## Routes',
    '',
    '| Méthode | Chemin | Rôle minimal | Idempotency-Key | Succès | Description |',
    '|---|---|---|---|---|---|',
    ...rows,
    '',
  ].join('\n');
}
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const out = buildOpenApi();
  if (process.argv.includes('--stdout')) process.stdout.write(out);
  else {
    writeFileSync(resolve(import.meta.dirname, '../packages/shared/openapi/api.yaml'), out);
    writeFileSync(resolve(import.meta.dirname, '../docs/api.md'), buildApiDoc());
  }
}
