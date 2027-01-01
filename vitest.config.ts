import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@yearguard/core': path.resolve(rootDir, 'packages/core/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    include: [
      'packages/*/src/__tests__/*.test.ts',
      'apps/*/src/__tests__/*.test.ts',
    ],
    globals: false,
    clearMocks: true,
    restoreMocks: true,
  },
});
