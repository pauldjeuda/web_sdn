import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, 'apps/web/test/e2e/**', 'apps/api/test/int/**', 'test-results/**'],
  },
});
