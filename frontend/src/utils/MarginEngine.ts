export type SymbolCode = "XAUUSD" | "EURUSD" | "GBPUSD" | "BTCUSD";
export type Side = "BUY" | "SELL";

export type PriceView = {
  t: number; // epoch ms
  bid: number;
  ask: number;
  mid: number;
};

export type Position = {
  id: string;
  symbol: SymbolCode;
  side: Side;
  lots: number;
  openTime: number; // epoch ms
  openPrice: number; // execution price (bid/ask)
  sl?: number | null;
  tp?: number | null;
};

export type AccountMetrics = {
  balance: number;
  equity: number;
  unrealized: number;
  marginUsed: number;
  freeMargin: number;
  marginLevel: number; // percent, Infinity when marginUsed=0
};

// Contract sizes (per 1.00 lot)
// XAUUSD: 1 lot = 100 ounces
// FX majors: 1 lot = 100,000 base currency units (priced in USD for *USD pairs here)
// BTCUSD: 1 lot = 1 BTC (simplified for demo)
export const CONTRACT_SIZE: Readonly<Record<SymbolCode, number>> = {
  XAUUSD: 100,
  EURUSD: 100_000,
  GBPUSD: 100_000,
  BTCUSD: 1,
};

export function clampNumber(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}

export function calcNotionalUsd(symbol: SymbolCode, lots: number, midPrice: number) {
  return midPrice * lots * CONTRACT_SIZE[symbol];
}

// XAUUSD requirement per prompt:
// Margin = (Price * Lots * 100) / Leverage
// (Which is the same as Notional/Leverage using contractSize=100)
export function calcMarginRequiredUsd(params: {
  symbol: SymbolCode;
  lots: number;
  midPrice: number;
  leverage: number;
}) {
  const leverage = Math.max(1, Math.floor(params.leverage));
  const notional = calcNotionalUsd(params.symbol, params.lots, params.midPrice);
  return notional / leverage;
}

export function calcUnrealizedPnlUsd(pos: Position, price: PriceView | undefined) {
  if (!price) return 0;
  const delta = (pos.side === "BUY" ? price.mid - pos.openPrice : pos.openPrice - price.mid) || 0;
  return delta * pos.lots * CONTRACT_SIZE[pos.symbol];
}

export function calcAccountMetrics(params: {
  balance: number;
  positions: Position[];
  prices: Partial<Record<SymbolCode, PriceView>>;
  leverage: number;
}): AccountMetrics {
  let unrealized = 0;
  let marginUsed = 0;

  for (const p of params.positions) {
    const px = params.prices[p.symbol];
    if (!px) continue;
    unrealized += calcUnrealizedPnlUsd(p, px);
    marginUsed += calcMarginRequiredUsd({
      symbol: p.symbol,
      lots: p.lots,
      midPrice: px.mid,
      leverage: params.leverage,
    });
  }

  const equity = params.balance + unrealized;
  const freeMargin = equity - marginUsed;
  const marginLevel = marginUsed > 0 ? (equity / marginUsed) * 100 : Number.POSITIVE_INFINITY;

  return {
    balance: params.balance,
    equity,
    unrealized,
    marginUsed,
    freeMargin,
    marginLevel,
  };
}

export function shouldStopOut(metrics: AccountMetrics) {
  return metrics.marginUsed > 0 && metrics.marginLevel < 30;
}

