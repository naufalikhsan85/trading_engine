import { Decimal } from 'decimal.js';
import { FEATURE_REFERENCES } from './constants.js';

function clamp(value: Decimal, min: number, max: number): Decimal {
  return Decimal.max(min, Decimal.min(max, value));
}

/**
 * Spread Score (T033): for a taker strategy that crosses the spread on entry/exit, a TIGHTER spread
 * is better (less cost), so the score is highest at zero spread and falls to 0 at the max healthy
 * spread. This aligns the score with the bot's marketable-order execution.
 */
export function computeSpreadScore(bid: string, ask: string): number {
  const bidD = new Decimal(bid);
  const askD = new Decimal(ask);
  const mid = bidD.add(askD).div(2);
  if (mid.lte(0)) return 0;

  const spreadPct = askD.sub(bidD).div(mid);
  const ratio = spreadPct.div(FEATURE_REFERENCES.maxHealthySpreadPct);
  return clamp(new Decimal(1).sub(ratio).mul(100), 0, 100).toNumber();
}

/** Liquidity Score (T034): blends 24h volume and combined orderbook depth. */
export function computeLiquidityScore(volume24h: string, bidDepth: string, askDepth: string): number {
  const volumeComponent = clamp(
    new Decimal(volume24h).div(FEATURE_REFERENCES.liquidityVolumeRef).mul(100),
    0,
    100,
  );
  const totalDepth = new Decimal(bidDepth).add(askDepth);
  const depthComponent = clamp(
    totalDepth.div(FEATURE_REFERENCES.liquidityDepthRef).mul(100),
    0,
    100,
  );

  return volumeComponent.mul(0.6).add(depthComponent.mul(0.4)).toNumber();
}

/**
 * Volatility Score (T035): peaks at an "ideal" volatility level and falls off when
 * volatility is too low (dead market) or too extreme (dangerous).
 */
export function computeVolatilityScore(volatility: string): number {
  const vol = new Decimal(volatility);
  const ideal = new Decimal(FEATURE_REFERENCES.idealVolatilityPct);
  if (ideal.lte(0)) return 0;

  const deviation = vol.sub(ideal).div(ideal);
  const score = new Decimal(Math.exp(-deviation.pow(2).toNumber())).mul(100);
  return clamp(score, 0, 100).toNumber();
}

/**
 * Momentum Score (T036): compares the current mid price against the previous snapshot's
 * mid price. 50 = neutral/no data, >50 = upward momentum, <50 = downward momentum.
 */
export function computeMomentumScore(
  currentBid: string,
  currentAsk: string,
  previous?: { bid: string; ask: string },
): number {
  if (!previous) return 50;

  const currentMid = new Decimal(currentBid).add(currentAsk).div(2);
  const previousMid = new Decimal(previous.bid).add(previous.ask).div(2);
  if (previousMid.lte(0)) return 50;

  const pctChange = currentMid.sub(previousMid).div(previousMid);
  const normalized = clamp(
    pctChange.div(FEATURE_REFERENCES.strongMomentumPct),
    -1,
    1,
  );
  return normalized.mul(50).add(50).toNumber();
}

/** Depth Score (T037): rewards deep, balanced orderbooks. */
export function computeDepthScore(bidDepth: string, askDepth: string, imbalance: string): number {
  const totalDepth = new Decimal(bidDepth).add(askDepth);
  const depthComponent = clamp(
    totalDepth.div(FEATURE_REFERENCES.liquidityDepthRef).mul(100),
    0,
    100,
  );
  const balanceComponent = clamp(new Decimal(1).sub(new Decimal(imbalance).abs()).mul(100), 0, 100);

  return depthComponent.mul(0.5).add(balanceComponent.mul(0.5)).toNumber();
}

/** Fill Probability (T038): tighter spreads and deeper books make a maker order more likely to fill. */
export function computeFillProbability(
  bid: string,
  ask: string,
  bidDepth: string,
  askDepth: string,
): number {
  const bidD = new Decimal(bid);
  const askD = new Decimal(ask);
  const mid = bidD.add(askD).div(2);
  const spreadPct = mid.gt(0) ? askD.sub(bidD).div(mid) : new Decimal(0);

  const spreadComponent = clamp(
    new Decimal(1).sub(spreadPct.div(FEATURE_REFERENCES.maxHealthySpreadPct)).mul(100),
    0,
    100,
  );
  const totalDepth = new Decimal(bidDepth).add(askDepth);
  const depthComponent = clamp(
    totalDepth.div(FEATURE_REFERENCES.liquidityDepthRef).mul(100),
    0,
    100,
  );

  return spreadComponent.mul(0.6).add(depthComponent.mul(0.4)).toNumber();
}
