import { defineConfig } from 'vitest/config';

// Tests d'intégration « boîte noire » : ils ciblent une pile démarrée (scripts/native-stack.sh ou docker compose).
export default defineConfig({
  test: {
    include: ['apps/api/test/int/**/*.int.test.ts'],
    globalSetup: ['apps/api/test/int/global-teardown.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
