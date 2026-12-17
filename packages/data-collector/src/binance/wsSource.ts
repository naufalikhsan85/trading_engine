import type { Logger } from 'pino';
import type { SymbolInfo } from '@algo/contracts';
import { buildBookSnapshot } from '../bookStats.js';
import type { Health } from '../health.js';
import type { MarketDataSink } from '../sink.js';
import {
  parseWsAggTrade,
  parseWsKline,
  parseWsTicker,
  symbolFromStream,
  type WsAggTradeEvent,
  type WsKlineEvent,
  type WsPartialDepth,
  type WsTickerEvent,
} from './parsers.js';
import { TICKER_ALL_STREAM, buildStreamGroups, streamUrl } from './streams.js';

/** Binance closes every connection after 24h; rotate a little earlier on our terms. */
export const DEFAULT_ROTATE_AFTER_MS = 23 * 3_600_000;
/** Every group carries at least one stream that ticks at least every few seconds. */
const DEFAULT_STALE_AFTER_MS = 60_000;
const DEFAULT_WATCHDOG_MS = 15_000;
const MAX_BACKOFF_MS = 60_000;

export function routeMessage(
  stream: string,
  data: unknown,
  sink: MarketDataSink,
  universe: Set<string>,
  now: number,
): void {
  if (stream === TICKER_ALL_STREAM) {
    for (const ev of data as WsTickerEvent[]) {
      if (universe.has(ev.s)) sink.ticker(parseWsTicker(ev));
    }
    return;
  }
  if (stream.includes('@kline_')) {
    const c = parseWsKline(data as WsKlineEvent);
    if (c && universe.has(c.symbol)) sink.candle(c);
  } else if (stream.endsWith('@aggTrade')) {
    const ev = data as WsAggTradeEvent;
    if (universe.has(ev.s)) sink.trade(parseWsAggTrade(ev));
  } else if (stream.includes('@depth')) {
    const d = data as WsPartialDepth;
    sink.book(buildBookSnapshot('binance', symbolFromStream(stream), now, d.bids, d.asks));
  }
}

export type WsFactory = new (url: string) => WebSocket;

export interface WsOptions {
  factory?: WsFactory;
  rotateAfterMs?: number;
  staleAfterMs?: number;
  watchdogMs?: number;
}

export class WsConnection {
  private ws: WebSocket | null = null;
  private stopped = false;
  private backoff = 1000;
  private openedAt = 0;
  private lastMsgAt = 0;
  private rotateTimer: NodeJS.Timeout | null = null;
  private watchdog: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private readonly factory: WsFactory;
  private readonly rotateAfterMs: number;
  private readonly staleAfterMs: number;
  private readonly watchdogMs: number;

  constructor(
    readonly name: string,
    private readonly url: string,
    private readonly onMessage: (stream: string, data: unknown) => void,
    private readonly health: Health,
    private readonly log: Logger,
    private readonly onReconnected: () => void,
    opts: WsOptions = {},
  ) {
    this.factory = opts.factory ?? WebSocket;
    this.rotateAfterMs = opts.rotateAfterMs ?? DEFAULT_ROTATE_AFTER_MS;
    this.staleAfterMs = opts.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
    this.watchdogMs = opts.watchdogMs ?? DEFAULT_WATCHDOG_MS;
  }

  start(): void {
    this.connect(false);
    this.watchdog = setInterval(() => {
      if (this.ws && Date.now() - this.lastMsgAt > this.staleAfterMs) {
        this.log.warn({ conn: this.name }, 'no messages, recycling connection');
        this.abandon(this.ws);
      }
    }, this.watchdogMs);
  }

  /**
   * Drop a socket and reconnect WITHOUT waiting for its close event: on a half-open TCP connection (e.g. a NAT
   * that forgot the mapping) close() starts a handshake that never completes, so onclose may never fire.
   */
  private abandon(ws: WebSocket): void {
    if (this.ws !== ws) return;
    this.ws = null;
    try {
      ws.close();
    } catch {
      // already closing
    }
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.rotateTimer) clearTimeout(this.rotateTimer);
    this.rotateTimer = null;
    if (this.stopped) return;
    // A connection that lived a while resets the backoff; a flapping one keeps growing it.
    if (this.openedAt > 0 && Date.now() - this.openedAt > 30_000) this.backoff = 1000;
    const delay = Math.min(MAX_BACKOFF_MS, this.backoff) + Math.floor(Math.random() * 500);
    this.backoff = Math.min(MAX_BACKOFF_MS, this.backoff * 2);
    this.openedAt = 0;
    this.health.reconnect(`binance:${this.name}`);
    this.log.warn({ conn: this.name, delay }, 'ws closed, reconnecting');
    this.retryTimer = setTimeout(() => this.connect(true), delay);
  }

  stop(): void {
    this.stopped = true;
    for (const t of [this.rotateTimer, this.retryTimer]) if (t) clearTimeout(t);
    if (this.watchdog) clearInterval(this.watchdog);
    this.ws?.close();
  }

  private connect(isReconnect: boolean): void {
    if (this.stopped) return;
    const ws = new this.factory(this.url);
    this.ws = ws;
    // The watchdog also covers an attempt that never opens.
    this.lastMsgAt = Date.now();

    ws.onopen = () => {
      this.openedAt = Date.now();
      this.lastMsgAt = this.openedAt;
      this.log.info({ conn: this.name }, 'ws open');
      if (isReconnect) this.onReconnected();
      this.rotateTimer = setTimeout(() => {
        this.log.info({ conn: this.name }, 'rotating connection before 24h limit');
        this.abandon(ws);
      }, this.rotateAfterMs);
    };

    ws.onmessage = (ev) => {
      this.lastMsgAt = Date.now();
      this.health.touch(`binance:${this.name}`, this.lastMsgAt);
      try {
        const msg = JSON.parse(String(ev.data)) as { stream?: string; data?: unknown; e?: string };
        if (msg.stream !== undefined) this.onMessage(msg.stream, msg.data);
        else if (msg.e === 'serverShutdown') ws.close();
      } catch (err) {
        this.health.error(`binance:${this.name}`);
        this.log.warn({ err, conn: this.name }, 'bad ws message');
      }
    };

    ws.onerror = () => this.health.error(`binance:${this.name}`);

    ws.onclose = () => {
      if (this.ws !== ws) return; // abandoned earlier: its replacement is already scheduled
      this.ws = null;
      this.scheduleReconnect();
    };
  }
}

export class BinanceWsSource {
  private conns: WsConnection[] = [];

  constructor(
    private readonly wsBase: string,
    private readonly sink: MarketDataSink,
    private readonly health: Health,
    private readonly log: Logger,
    private readonly onReconnected: () => void,
    private readonly wsOpts: WsOptions = {},
  ) {}

  start(symbols: SymbolInfo[], focus: Set<string>): void {
    const names = symbols.map((s) => s.symbol);
    const universe = new Set(names);
    const groups = buildStreamGroups(names, focus);
    this.log.info({ symbols: names.length, connections: groups.length }, 'starting binance ws');

    groups.forEach((streams, i) => {
      const conn = new WsConnection(
        `c${i}`,
        streamUrl(this.wsBase, streams),
        (stream, data) => routeMessage(stream, data, this.sink, universe, Date.now()),
        this.health,
        this.log,
        this.onReconnected,
        this.wsOpts,
      );
      this.conns.push(conn);
      // Stagger opens: 300 connection attempts per 5 minutes per IP is the limit.
      setTimeout(() => conn.start(), i * 300);
    });
  }

  stop(): void {
    for (const c of this.conns) c.stop();
    this.conns = [];
  }
}
