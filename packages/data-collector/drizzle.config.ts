import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: '../contracts/src/schema.ts',
  out: './drizzle',
});
