import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { parseConfig } from './config.js';
import { createDb } from './db.js';

const cfg = parseConfig(process.env);
const { db, pool } = createDb(cfg.databaseUrl);
await migrate(db, { migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)) });
await pool.end();
console.log('migrations applied');
