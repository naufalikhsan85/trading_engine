/**
 * Live check against the public endpoints, no database needed. Verifies that the parsers
 * accept real responses and that the Binance combined stream delivers the message types
 * the collector routes. Run: npm run smoke -w @algo/data-collector
 */
import { createLogger } from '../src/logger.js';
import { TokenBucket } from '../src/rateLimiter.js';
import { BinanceRest } from '../src/binance/rest.js';
import { IndodaxRest } from '../src/indodax/rest.js';
import { parseTickerAll } from '../src/indodax/parsers.js';
import { TICKER_ALL_STREAM, streamUrl } from '../src/binance/streams.js';
import { onlyClosed } from '../src/binance/backfill.js';
import { ForexPoller, indodaxUsdtIdrRate } from '../src/fx.js';
import { Health } from '../src/health.js';

const log = createLogger('warn', false);
const restUrl = process.env.BINANCE_REST_URL ?? 'https://data-api.binance.vision';
const wsUrl = process.env.BINANCE_WS_URL ?? 'wss://data-stream.binance.vision';

let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
  if (!ok) failures++;
}

const bin = new BinanceRest(restUrl, new TokenBucket(600, 600), log);
const binSymbols = await bin.exchangeInfo();
const usdt = binSymbols.filter((s) => s.quote === 'USDT' && s.status === 'trading');
check('binance exchangeInfo', usdt.length > 100, `${usdt.length} trading USDT pairs`);
const btc = binSymbols.find((s) => s.symbol === 'BTCUSDT');
check('binance BTCUSDT filters', !!btc?.tickSize && !!btc.stepSize && !!btc.minNotional, JSON.stringify(btc));

const bars = await bin.klines('BTCUSDT', '1m', { limit: 5 });
check('binance klines', bars.length === 5 && Number(bars[0]?.close) > 0, `last close ${bars.at(-1)?.close}`);
check('binance onlyClosed drops forming bar', onlyClosed(bars, '1m', Date.now()).length === 4);

const ind = new IndodaxRest(new TokenBucket(30, 150), log);
const indSymbols = await ind.pairs();
const idr = indSymbols.filter((s) => s.quote === 'idr' && s.status === 'trading');
check('indodax pairs', idr.length > 50, `${idr.length} trading IDR pairs`);
const map = new Map(indSymbols.map((s) => [s.symbol, s]));
const tickers = parseTickerAll(await ind.tickerAll(), map, Date.now());
const btcIdr = tickers.find((t) => t.symbol === 'btc_idr');
check('indodax ticker_all', !!btcIdr && Number(btcIdr.last) > 0, JSON.stringify(btcIdr));
if (btcIdr) {
  const skewS = Math.abs(Date.now() - btcIdr.ts) / 1000;
  check('indodax ticker timestamp normalised to ms', skewS < 600, `skew ${skewS.toFixed(0)}s`);
}
const depth = await ind.depth('btc_idr');
check('indodax depth', depth.bids.length > 0 && depth.asks.length > 0 && Number(depth.bids[0]![0]) < Number(depth.asks[0]![0]), `${depth.bids.length} bids / ${depth.asks.length} asks`);
const trades = await ind.trades('btc_idr');
check('indodax trades', trades.length > 0, `${trades.length} trades, newest ${new Date(trades[0]?.ts ?? 0).toISOString()}`);
const hist = await ind.history('btc_idr', '1h', Date.now() - 6 * 3_600_000, Date.now());
check('indodax history_v2', hist.length > 0 && Number(hist[0]?.close) > 0, `${hist.length} bars, first ${new Date(hist[0]?.openTime ?? 0).toISOString()}`);

const forex = await new ForexPoller({ fx: () => {} } as never, new Health(), log, 60_000).poll();
check('forex USD/IDR reference', !!forex && Number(forex.rate) > 5000, forex ? `${forex.source} ${forex.rate}` : 'no source answered');
const usdtIdr = tickers.find((t) => t.symbol === 'usdt_idr');
const executable = usdtIdr ? indodaxUsdtIdrRate(usdtIdr, usdtIdr.ts) : null;
check('indodax usdt_idr executable rate', !!executable, executable?.rate ?? 'usdt_idr missing');
if (forex && executable) {
  const gapPct = (Math.abs(Number(executable.rate) - Number(forex.rate)) / Number(forex.rate)) * 100;
  check('indodax usdt_idr within 3% of forex USD/IDR', gapPct < 3, `gap ${gapPct.toFixed(2)}%`);
}

const streams = [TICKER_ALL_STREAM, 'btcusdt@kline_1m', 'btcusdt@aggTrade', 'btcusdt@depth20@1000ms'];
const seen = new Map<string, number>();
await new Promise<void>((resolve) => {
  const ws = new WebSocket(streamUrl(wsUrl, streams));
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data)) as { stream?: string };
    if (m.stream) seen.set(m.stream, (seen.get(m.stream) ?? 0) + 1);
  };
  ws.onerror = () => resolve();
  setTimeout(() => {
    ws.close();
    resolve();
  }, 12_000);
});
for (const s of streams) check(`binance ws ${s}`, (seen.get(s) ?? 0) > 0, `${seen.get(s) ?? 0} msgs in 12s`);

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
