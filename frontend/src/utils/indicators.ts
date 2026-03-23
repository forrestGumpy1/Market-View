import type { CandlestickData, LineData, UTCTimestamp } from "lightweight-charts";

export function calcMA(bars: CandlestickData<UTCTimestamp>[], period: number): LineData<UTCTimestamp>[] {
  if (bars.length < period) return [];
  const out: LineData<UTCTimestamp>[] = [];
  let sum = 0;
  for (let i = 0; i < bars.length; i++) {
    sum += bars[i].close;
    if (i >= period) sum -= bars[i - period].close;
    if (i >= period - 1) out.push({ time: bars[i].time, value: sum / period });
  }
  return out;
}

export function calcRSI(bars: CandlestickData<UTCTimestamp>[], period: number): LineData<UTCTimestamp>[] {
  if (bars.length < period + 1) return [];
  const out: LineData<UTCTimestamp>[] = [];

  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const ch = bars[i].close - bars[i - 1].close;
    if (ch >= 0) gain += ch;
    else loss += -ch;
  }

  const push = (i: number, g: number, l: number) => {
    const rs = l === 0 ? 100 : g / l;
    const rsi = 100 - 100 / (1 + rs);
    out.push({ time: bars[i].time, value: rsi });
  };

  push(period, gain / period, loss / period);
  let avgGain = gain / period;
  let avgLoss = loss / period;

  for (let i = period + 1; i < bars.length; i++) {
    const ch = bars[i].close - bars[i - 1].close;
    const g = ch > 0 ? ch : 0;
    const l = ch < 0 ? -ch : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    push(i, avgGain, avgLoss);
  }

  return out;
}

