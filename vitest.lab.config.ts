import { defineConfig } from 'vitest/config';

// Laboratoire réel partiel : cible l'API en INFRA_MODE=real (voir scripts/lab/real-lab.sh).
export default defineConfig({
  test: {
    include: ['apps/api/test/lab/**/*.lab.test.ts'],
    testTimeout: 120_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
