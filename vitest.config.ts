import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/**/*.test.ts', 'apps/server/**/*.test.ts', 'apps/web/src/**/*.test.ts'],
    setupFiles: ['./packages/core/src/testing/setup.ts'],
    globalSetup: ['./packages/core/src/testing/global-setup.ts'],
    // DB-backed tests share one SQLite file per worker; keep a single worker so
    // suites don't race on the same database.
    // Each test drives a whole trade through an in-process Postgres: two or three seconds on a
    // quiet machine, and past the default 5 s on a busy one (a build or a browser alongside).
    // A slow machine is not a failing test.
    testTimeout: 20_000,
    hookTimeout: 30_000,
    pool: 'forks',
    maxWorkers: 1,
    minWorkers: 1,
  },
});
