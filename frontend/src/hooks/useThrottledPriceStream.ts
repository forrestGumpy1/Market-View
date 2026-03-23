import { useEffect, useRef, useState } from "react";
import type { PriceView, SymbolCode } from "../utils/MarginEngine";

export type Dir = "up" | "down" | "flat";
export type PriceViewWithDir = PriceView & { dir: Dir };

type PriceUpdate = {
  t: number; // epoch ms
  s: SymbolCode;
  bid: number;
  ask: number;
};

export function useThrottledPriceStream(opts: {
  url: string;
  flushMs: number;
  symbols: readonly SymbolCode[];
}) {
  const { url, flushMs, symbols } = opts;

  const bufferRef = useRef<Map<SymbolCode, PriceUpdate>>(new Map());
  const lastMidRef = useRef<Map<SymbolCode, number>>(new Map());
  const wsRef = useRef<WebSocket | null>(null);

  const [connected, setConnected] = useState(false);
  const [prices, setPrices] = useState<Partial<Record<SymbolCode, PriceViewWithDir>>>({});

  useEffect(() => {
    let closed = false;
    const ws = new WebSocket(url);
    wsRef.current = ws;

    ws.onopen = () => {
      if (closed) return;
      setConnected(true);
    };
    ws.onclose = () => {
      if (closed) return;
      setConnected(false);
    };
    ws.onerror = () => {
      if (closed) return;
      setConnected(false);
    };
    ws.onmessage = (evt) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(evt.data as string);
      } catch {
        return;
      }
      if (!parsed || typeof parsed !== "object") return;
      if ("type" in (parsed as any)) return; // hello/subAck/etc

      const update = parsed as PriceUpdate;
      if (!update.s || !update.t) return;
      bufferRef.current.set(update.s, update);
    };

    const flush = window.setInterval(() => {
      if (bufferRef.current.size === 0) return;

      const next: Partial<Record<SymbolCode, PriceViewWithDir>> = {};
      for (const sym of symbols) {
        const u = bufferRef.current.get(sym);
        if (!u) continue;
        const mid = (u.bid + u.ask) / 2;
        const prev = lastMidRef.current.get(sym);
        const dir: Dir = prev == null ? "flat" : mid > prev ? "up" : mid < prev ? "down" : "flat";
        lastMidRef.current.set(sym, mid);
        next[sym] = { t: u.t, bid: u.bid, ask: u.ask, mid, dir };
      }

      bufferRef.current.clear();
      setPrices((prev) => ({ ...prev, ...next }));
    }, flushMs);

    return () => {
      closed = true;
      window.clearInterval(flush);
      try {
        ws.close();
      } catch {}
    };
  }, [url, flushMs, symbols]);

  return { connected, prices };
}

