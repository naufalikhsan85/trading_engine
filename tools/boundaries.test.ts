import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const PACKAGES = join(import.meta.dirname, '..', 'packages');
const PLUGINS = ['data-collector', 'strategy', 'executor'];

function sourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === 'node_modules' || name === 'dist' ? [] : sourceFiles(p);
    return /\.(ts|mts|js|mjs|json)$/.test(name) ? [p] : [];
  });
}

describe('plugin boundaries', () => {
  for (const plugin of PLUGINS) {
    it(`${plugin} only depends on @algo/contracts, never on another plugin`, () => {
      const others = PLUGINS.filter((p) => p !== plugin);
      const offenders: string[] = [];
      for (const file of sourceFiles(join(PACKAGES, plugin))) {
        const text = readFileSync(file, 'utf8');
        for (const other of others) {
          if (text.includes(`@algo/${other}`) || new RegExp(`['"][./]*packages/${other}`).test(text) || text.includes(`../${other}/`)) {
            offenders.push(`${file} -> ${other}`);
          }
        }
      }
      expect(offenders).toEqual([]);
    });
  }

  it('collector never touches trading code or keys', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(join(PACKAGES, 'data-collector', 'src'))) {
      if (file.endsWith('.test.ts')) continue;
      if (/API_KEY|API_SECRET|PRIVATE_KEY|\/tapi|signedRequest|placeOrder/i.test(readFileSync(file, 'utf8'))) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });

  it('executor has no path to non-Indodax venues (spec: Indodax is the only execution venue)', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(join(PACKAGES, 'executor', 'src'))) {
      if (file.endsWith('.test.ts')) continue;
      if (/binance|bybit|okx|arbitrage|leverage|margin|withdraw(?!al)/i.test(readFileSync(file, 'utf8'))) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });
});
