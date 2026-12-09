import { cpSync, existsSync } from 'node:fs';

const src = 'src/portal/views';
const dest = 'dist/portal/views';

if (existsSync(src)) {
  cpSync(src, dest, { recursive: true });
}
