import fs from 'node:fs';
import { dec, ExecutionCoordinator, Ledger, PaperVenue } from '@algo/executor';
import type { ExecutionVenue, LedgerEvent, OrderBook, PaperVenueState, Tracked } from '@algo/executor';
import type { PaperRunConfig } from './config.js';

export interface DayMark {
  date: string; // UTC yyyy-mm-dd
  startEquity: string;
  startExternalFlow: string;
}

export interface TickReport {
  at: number;
  asOf: string | null;
  skipped?: string;
  /** Operator pause was active for this tick. */
  paused?: boolean;
  regime: string | null;
  macroOk: boolean | null;
  tradeable: boolean | null;
  target: string[];
  ranked: { symbol: string; rs: number }[];
  /** Submitted orders carry the limit price and client order id (used by the live shadow log). */
  actions: { symbol: string; action: string; reason: string; qty?: string; status?: string; price?: string; cid?: string }[];
  warnings: string[];
  equityIdr: string;
  cashIdr: string;
  reserveRatio: string;
  cryptoAllocation: string;
  positions: { symbol: string; qty: string; valueIdr: string; stop: string | null }[];
  reconciled: boolean;
  mismatches: string[];
  /** Momentum-vote lane only: the liquid universe with votes and filter flags, and the day's exits. */
  vote?: VoteTickInfo;
}

export interface VoteTickInfo {
  universe: { symbol: string; votes: number; crowded: boolean; surging: boolean; funding14d: number | null; surge: number | null }[];
  exits: { symbol: string; reason: string }[];
  /** Pairs ranked on the decision bar / pairs with the previous bar (data completeness). */
  coverage: string;
  unfiltered: number;
  excluded: number;
}

/** Everything needed to resume a multi-day paper run. Decimals are strings. */
export interface PaperState {
  version: 1;
  ledgerEvents: unknown[];
  journal: unknown[];
  venue: PaperVenueState;
  stops: Record<string, string>;
  lastAsOf: number | null;
  day: DayMark | null;
  reports: TickReport[];
}

export interface Runtime {
  ledger: Ledger;
  venue: PaperVenue;
  coord: ExecutionCoordinator;
  stops: Map<string, string>;
  lastAsOf: number | null;
  day: DayMark | null;
  reports: TickReport[];
  books: Map<string, OrderBook>;
}

export function newRuntime(cfg: PaperRunConfig, now: () => number, st: PaperState | null): Runtime {
  const books = new Map<string, OrderBook>();
  const venue = new PaperVenue(
    {
      buyFeeRate: cfg.limits.buyFeeRate,
      sellFeeRate: cfg.limits.sellFeeRate,
      markets: cfg.markets,
      now,
      maxBookAgeMs: cfg.maxBookAgeMs,
      restingFillFraction: cfg.restingFillFraction,
    },
    (s) => books.get(s) ?? null,
    '0',
  );
  const ledger = new Ledger();
  if (st) {
    venue.restoreState(st.venue);
    for (const e of st.ledgerEvents) ledger.append(e as LedgerEvent);
  }
  const journal = (st?.journal ?? []).map((j) => reviveTracked(j));
  const coord = new ExecutionCoordinator(
    { ledger, venue: venue as ExecutionVenue, now, buyFeeRate: cfg.limits.buyFeeRate, unknownGraceMs: cfg.unknownGraceMs },
    journal,
  );
  return {
    ledger,
    venue,
    coord,
    stops: new Map(Object.entries(st?.stops ?? {})),
    lastAsOf: st?.lastAsOf ?? null,
    day: st?.day ?? null,
    reports: st?.reports ?? [],
    books,
  };
}

export function initCapital(rt: Runtime, idr: string, at: number): void {
  if (rt.ledger.history().length > 0) throw new Error('state already initialised');
  rt.ledger.append({ id: 'dep:init', at, type: 'deposit', idr });
  rt.venue.tamperIdr(idr);
}

export function snapshot(rt: Runtime): PaperState {
  return JSON.parse(
    JSON.stringify({
      version: 1,
      ledgerEvents: rt.ledger.history(),
      journal: rt.coord.exportJournal(),
      venue: rt.venue.exportState(),
      stops: Object.fromEntries(rt.stops),
      lastAsOf: rt.lastAsOf,
      day: rt.day,
      reports: rt.reports.slice(-120),
    }),
  ) as PaperState;
}

function reviveTracked(j: unknown): Tracked {
  const t = j as { intent: Record<string, unknown> } & Record<string, unknown>;
  const i = t.intent;
  return {
    ...(t as unknown as Tracked),
    intent: { ...(i as object), quantity: dec(i.quantity as string), limitPrice: dec(i.limitPrice as string) } as Tracked['intent'],
    filledQty: dec(t.filledQty as string),
    executedQuote: dec(t.executedQuote as string),
    feeIdr: dec(t.feeIdr as string),
  };
}

export function loadState(file: string): PaperState | null {
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as PaperState) : null;
}

/** Atomic write: a crash mid-write never corrupts the previous state. */
export function saveState(file: string, st: PaperState): void {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(st, null, 1));
  fs.renameSync(tmp, file);
}
