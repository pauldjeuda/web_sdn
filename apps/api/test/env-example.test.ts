import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../../..');
const example = Object.fromEntries(
  readFileSync(resolve(root, '.env.example'), 'utf8')
    .split(/\r?\n/)
    .filter((line) => /^[A-Z_]+=/.test(line))
    .map((line) => {
      const i = line.indexOf('=');
      return [line.slice(0, i), line.slice(i + 1)];
    }),
);
const source = readFileSync(resolve(root, 'apps/api/src/config.ts'), 'utf8');
const configKeys = new Set(
  [...source.matchAll(/\b([A-Z][A-Z0-9_]+):\s*z\s*\./g)].map((match) => match[1]),
);
const defaults = new Map(
  [
    ...source.matchAll(
      /^[ \t]{4}([A-Z][A-Z0-9_]+):[ \t]*z[ \t]*\.([\s\S]*?)(?=^[ \t]{4}[A-Z][A-Z0-9_]+:|^[ \t]{2}\}[ \t]*$)/gm,
    ),
  ].flatMap((property) => {
    const value = property[2]?.match(/\.default\(\s*'?([^')]+)'?\s*\)/)?.[1];
    return value === undefined ? [] : [[property[1]!, value] as const];
  }),
);
// Variables lues par d’autres composants que config.ts de l'API (simulateur).
const OTHER_READERS = new Set(['SIM_LATENCY_MS', 'SIM_SEED']);

// Noms d’hôtes : .env.example vise Docker Compose (services « mysql », « redis », « simulator »), le code vise un poste local.
const HOSTNAME_VARIABLES = new Set(['CONTROLLER_URL', 'INFRA_URL', 'REDIS_URL', 'DB_HOST']);

describe('configuration : .env.example et config.ts sont cohérents', () => {
  it('chaque variable de .env.example est lue et validée par config.ts (ou par un composant déclaré)', () => {
    const dead = Object.keys(example).filter(
      (key) => !configKeys.has(key) && !OTHER_READERS.has(key),
    );
    expect(dead).toEqual([]);
  });
  it('les valeurs par défaut de config.ts égalent celles de .env.example', () => {
    const different = [...defaults]
      .filter(
        ([key, value]) => key in example && !HOSTNAME_VARIABLES.has(key) && example[key] !== value,
      )
      .map(([key, value]) => `${key}: code=${value} exemple=${example[key]}`);
    expect(different).toEqual([]);
  });
  it('RG5 les ports et CIDR de gestion viennent de la configuration, pas d’une constante du code', () => {
    const app = readFileSync(resolve(root, 'apps/api/src/flows-ops.ts'), 'utf8');
    expect(app).toContain('config.MANAGEMENT_CIDRS');
    expect(app).toContain('config.MANAGEMENT_PORTS');
    expect(app).not.toMatch(/ports:\s*\[22/);
  });
});
