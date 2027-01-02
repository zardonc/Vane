import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['packages/*/src/**/*.test.ts', 'packages/*/tests/**/*.test.ts', 'apps/*/src/**/*.test.ts', 'apps/*/tests/**/*.test.ts'],
    testTimeout: 60_000,
    projects: [
      {
        test: {
          name: 'correctness',
          environment: 'node',
          testTimeout: 60_000,
          include: ['packages/*/src/**/*.test.ts', 'packages/*/tests/**/*.test.ts', 'apps/*/src/**/*.test.ts', 'apps/*/tests/**/*.test.ts'],
          exclude: ['packages/knowledge-factory/tests/freshness.test.ts', '**/node_modules/**'],
          // Each worker launches real supervisor/provider trees and CIM probes.
          // Bound cross-worker Windows contention without weakening stop deadlines
          // or removing any correctness/performance assertions.
          ...(process.platform === 'win32' ? { maxWorkers: 1 } : {}),
          sequence: { groupOrder: 0 },
        },
      },
      {
        test: {
          name: 'freshness-performance',
          environment: 'node',
          testTimeout: 60_000,
          include: ['packages/knowledge-factory/tests/freshness.test.ts'],
          // Keep the full 5,000-file path and 1,000 ms assertion. Run it after
          // other fixtures finish so their filesystem/process load is excluded.
          maxWorkers: 1,
          fileParallelism: false,
          sequence: { groupOrder: 1 },
        },
      },
    ],
  },
});
