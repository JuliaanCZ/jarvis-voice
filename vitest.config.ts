import { defineConfig } from 'vitest/config';

const conditions = ['jarvis-source'];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts', 'test/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.ts', 'apps/*/src/**/*.ts'],
      reporter: ['text', 'text-summary'],
      thresholds: {
        'packages/config/src/**': { lines: 90, branches: 90 },
        'packages/core/src/**': { lines: 90, branches: 90 },
        'packages/security/src/**': { lines: 90, branches: 90 },
        'packages/alexa/src/**': { lines: 90, branches: 90 },
        'packages/gateway/src/**': { lines: 90, branches: 90 },
        'packages/ai-fake/src/**': { lines: 90, branches: 90 },
        'packages/calendar-fake/src/**': { lines: 90, branches: 90 },
        'packages/calendar-google/src/**': { lines: 90, branches: 90 },
        'packages/store-memory/src/**': { lines: 90, branches: 90 },
        'packages/store-sqlite/src/**': { lines: 90, branches: 90 },
      },
    },
  },
});
