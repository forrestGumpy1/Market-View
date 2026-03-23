import type { SymbolCode } from "./MarginEngine";

export function fmt2(n: number) {
  return Math.round(n * 100) / 100;
}

export function fmtMoney(n: number) {
  const s = Math.abs(n).toFixed(2);
  const parts = s.split(".");
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (n < 0 ? "-" : "") + parts.join(".");
}

export function fmtPrice(sym: SymbolCode, n: number) {
  const digits = sym === "BTCUSD" ? 2 : sym === "XAUUSD" ? 2 : 5;
  return n.toFixed(digits);
}

export function fmtSpread(sym: SymbolCode, bid: number, ask: number) {
  const sp = ask - bid;
  if (sym === "EURUSD" || sym === "GBPUSD") return (sp * 10_000).toFixed(1); // pips
  if (sym === "XAUUSD") return sp.toFixed(2);
  return sp.toFixed(2);
}

export function cx(...xs: Array<string | false | null | undefined>) {
  return xs.filter(Boolean).join(" ");
}

export function rid(prefix: string) {
  return `${prefix}_${Math.random().toString(16).slice(2)}_${Date.now()}`;
}

