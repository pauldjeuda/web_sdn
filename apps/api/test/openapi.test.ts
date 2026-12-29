import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { buildApiDoc, buildOpenApi } from '../../../scripts/gen-openapi.js';
import { ROUTES } from '../src/access.js';

const root = resolve(import.meta.dirname, '../../..');
const read = (file: string): string => readFileSync(resolve(root, file), 'utf8');
const norm = (path: string): string => path.replace(/:([A-Za-z]+)/g, '{$1}');
const operations = (doc: { paths: Record<string, Record<string, unknown>> }): string[] =>
  Object.entries(doc.paths)
    .flatMap(([path, item]) =>
      Object.keys(item)
        .filter((m) => ['get', 'post', 'put', 'patch', 'delete'].includes(m))
        .map((m) => `${m.toUpperCase()} ${path}`),
    )
    .sort();

describe('contrats OpenAPI', () => {
  it('api.yaml commité est identique à la sortie du générateur (npx tsx scripts/gen-openapi.ts)', () => {
    expect(read('packages/shared/openapi/api.yaml')).toBe(buildOpenApi());
  });
  it('docs/api.md est identique à la sortie du générateur', () => {
    expect(read('docs/api.md')).toBe(buildApiDoc());
  });
  it('chaque route du registre est dans api.yaml et inversement', () => {
    const doc = parse(read('packages/shared/openapi/api.yaml'));
    expect(operations(doc)).toEqual(ROUTES.map((r) => `${r.method} ${norm(r.path)}`).sort());
  });
  it('toute mutation du registre déclare l’en-tête Idempotency-Key', () => {
    const doc = parse(read('packages/shared/openapi/api.yaml'));
    for (const route of ROUTES.filter((r) => r.idempotent)) {
      const op = doc.paths[norm(route.path)][route.method.toLowerCase()];
      expect(
        op.parameters.some((p: { name: string }) => p.name === 'Idempotency-Key'),
        `${route.method} ${route.path}`,
      ).toBe(true);
    }
  });
  it('les routes du simulateur /controller et /infra sont toutes décrites par controller.yaml et infra.yaml (même contrat que l’agent réel)', () => {
    const source = read('services/simulator/src/server.ts');
    const found = [
      ...source.matchAll(/^app\.(get|post|put|delete|patch)\('\/(controller|infra)(\/[^']*)?'/gm),
    ].map((m) => ({
      method: m[1]!.toUpperCase(),
      kind: m[2]!,
      path: (m[3] ?? '').replace(/:([A-Za-z]+)/g, '{$1}'),
    }));
    expect(found.length).toBeGreaterThan(10);
    const docs = {
      controller: operations(parse(read('packages/shared/openapi/controller.yaml'))),
      infra: operations(parse(read('packages/shared/openapi/infra.yaml'))),
    } as const;
    const missing = found
      .filter(
        (f) =>
          !docs[f.kind as 'controller' | 'infra'].some(
            (op) =>
              op ===
                `${f.method} ${f.path}`.replace(
                  /\{(dpid|name|cookie|meterId|id)\}/g,
                  (_x, n: string) => `{${n}}`,
                ) ||
              op.replace(/\{[^}]+\}/g, '{}') ===
                `${f.method} ${f.path}`.replace(/\{[^}]+\}/g, '{}'),
          ),
      )
      .map((f) => `${f.method} /${f.kind}${f.path}`);
    expect(missing).toEqual([]);
  });
});
