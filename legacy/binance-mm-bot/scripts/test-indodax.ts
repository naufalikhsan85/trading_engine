/**
 * Standalone read-only sanity check for IndodaxExchange against mainnet
 * (step 3 of AOH_IMPLEMENTATION_PLAN.md §5, before §6.1 QA).
 *
 * Run with: npm run test:indodax
 *
 * Reads INDODAX_API_KEY / INDODAX_SECRET from the environment, falling back
 * to ../credentials/indodax.txt (format: "apikey:...\nsecret:...").
 * Only calls read-only endpoints (getInfo, /pairs, /depth) - places no orders.
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';

function loadCredentialsFallback(): void {
  if (process.env.INDODAX_API_KEY && process.env.INDODAX_SECRET) return;
  try {
    const text = readFileSync(resolve(import.meta.dirname, '../../credentials/indodax.txt'), 'utf8');
    const apiKey = /apikey:(\S+)/.exec(text)?.[1];
    const secret = /secret:(\S+)/.exec(text)?.[1];
    if (apiKey) process.env.INDODAX_API_KEY ??= apiKey;
    if (secret) process.env.INDODAX_SECRET ??= secret;
  } catch {
    // no fallback file; rely on env vars
  }
}

loadCredentialsFallback();

// Satisfy required-but-unused config fields for this standalone script.
process.env.BINANCE_API_KEY ??= 'unused';
process.env.BINANCE_API_PRIVATE_KEY ??= 'unused';
process.env.DATABASE_URL ??= 'postgres://unused:unused@localhost:5432/unused';

const { IndodaxExchange } = await import('../src/exchange/IndodaxExchange.js');

async function main(): Promise<void> {
  const exchange = new IndodaxExchange();

  console.log('--- getBalances() ---');
  const balances = await exchange.getBalances();
  for (const b of balances) {
    if (b.free.greaterThan(0) || b.locked.greaterThan(0)) {
      console.log(`${b.asset}: free=${b.free.toString()} locked=${b.locked.toString()}`);
    }
  }

  console.log('\n--- getSymbolFilters("btcidr") ---');
  console.log(await exchange.getSymbolFilters('btcidr'));

  console.log('\n--- getOrderbookDepth("btcidr", 5) ---');
  const depth = await exchange.getOrderbookDepth('btcidr', 5);
  console.log('best bid:', depth.bids[0]);
  console.log('best ask:', depth.asks[0]);

  console.log('\n--- getSymbolFilters("usdtidr") ---');
  console.log(await exchange.getSymbolFilters('usdtidr'));
}

main().catch((err) => {
  console.error('test-indodax failed:', err);
  process.exitCode = 1;
});
