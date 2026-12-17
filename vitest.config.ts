import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: {
    alias: {
      '@algo/contracts': fileURLToPath(new URL('./packages/contracts/src/index.ts', import.meta.url)),
      '@algo/strategy': fileURLToPath(new URL('./packages/strategy/src/index.ts', import.meta.url)),
      '@algo/executor': fileURLToPath(new URL('./packages/executor/src/index.ts', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    include: ['packages/*/src/**/*.test.ts', 'tools/**/*.test.ts'],
    fileParallelism: false,
  },
});
