export const TRADING_MODES = ['PAPER', 'LIVE'] as const;

export type TradingMode = (typeof TRADING_MODES)[number];

/** Maps the boolean settings.paperMode flag onto the TradingMode discriminator. */
export function modeFromPaperFlag(paperMode: boolean): TradingMode {
  return paperMode ? 'PAPER' : 'LIVE';
}
