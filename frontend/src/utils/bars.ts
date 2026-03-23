import type { CandlestickData, UTCTimestamp } from "lightweight-charts";
import type { SymbolCode } from "./MarginEngine";

export type Tf = "1m" | "5m" | "1h" | "1D";
export const TFS: readonly Tf[] = ["1m", "5m", "1h", "1D"] as const;
export const TF_SEC: Readonly<Record<Tf, number>> = { "1m": 60, "5m": 300, "1h": 3600, "1D": 86400 };

export type BarsEntry = { bars: CandlestickData<UTCTimestamp>[]; cur: CandlestickData<UTCTimestamp> | null };
export type BarsStore = Record<SymbolCode, Partial<Record<Tf, BarsEntry>>>;

export function upsertBar(entry: BarsEntry, tMs: number, tf: Tf, mid: number) {
  const bucket = Math.floor(tMs / 1000 / TF_SEC[tf]) * TF_SEC[tf];
  const time = bucket as UTCTimestamp;
  if (!entry.cur || entry.cur.time !== time) {
    const o = mid;
    entry.cur = { time, open: o, high: o, low: o, close: o };
    entry.bars.push(entry.cur);
    if (entry.bars.length > 800) entry.bars.splice(0, entry.bars.length - 800);
  } else {
    entry.cur.high = Math.max(entry.cur.high, mid);
    entry.cur.low = Math.min(entry.cur.low, mid);
    entry.cur.close = mid;
  }
}

