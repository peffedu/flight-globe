import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

// `server-only` throws outside the react-server condition; tests import server modules directly.
const serverOnlyStub = resolve(import.meta.dirname, 'node_modules/server-only/empty.js');

export default defineConfig({
  // Vite 8 resolves the tsconfig `paths` (@/*, @data/*) natively.
  resolve: { tsconfigPaths: true, alias: { 'server-only': serverOnlyStub } },
  test: {
    setupFiles: ['./vitest.setup.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/domain/**/*.ts'],
      exclude: ['src/domain/**/*.test.ts'],
      reporter: ['text', 'html', 'lcov'],
      thresholds: { lines: 90 },
    },
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
          exclude: ['src/components/**', 'tests/e2e/**'],
        },
      },
      {
        extends: true,
        test: {
          name: 'dom',
          environment: 'jsdom',
          include: ['src/components/**/*.test.{ts,tsx}'],
        },
      },
    ],
  },
});
