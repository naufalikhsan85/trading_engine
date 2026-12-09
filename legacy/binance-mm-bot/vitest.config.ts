import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    env: {
      BINANCE_API_KEY: 'test-key',
      BINANCE_API_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\ntest\n-----END PRIVATE KEY-----',
      DATABASE_URL: 'postgres://test:test@localhost:5432/test',
    },
  },
});
