import { useState } from "react";
import type { Position, Side, SymbolCode } from "../utils/MarginEngine";
import { CONTRACT_SIZE, calcUnrealizedPnlUsd } from "../utils/MarginEngine";
import type { PriceViewWithDir } from "../hooks/useThrottledPriceStream";
import { cx, fmtMoney, fmtPrice } from "../utils/terminalFormat";

export type PendingOrder = {
  id: string;
  createdTime: number;
  symbol: SymbolCode;
  side: Side;
  lots: number;
  limitPrice: number;
  sl?: number | null;
  tp?: number | null;
};

export type ClosedTrade = {
  id: string;
  symbol: SymbolCode;
  side: Side;
  lots: number;
  openTime: number;
  closeTime: number;
  openPrice: number;
  closePrice: number;
  pnl: number;
  reason: "MANUAL" | "SL" | "TP" | "STOP_OUT" | "LIMIT_FILL";
};

export default function BottomTabs(props: {
  symbol: SymbolCode;
  prices: Partial<Record<SymbolCode, PriceViewWithDir>>;
  positions: Position[];
  orders: PendingOrder[];
  history: ClosedTrade[];
  onClosePosition: (id: string, reason?: ClosedTrade["reason"]) => void;
  onCancelOrder: (id: string) => void;
}) {
  const { symbol, prices, positions, orders, history, onClosePosition, onCancelOrder } = props;
  const [tab, setTab] = useState<"positions" | "orders" | "history">("positions");

  const tabBtn = (k: typeof tab, label: string) => (
    <button
      type="button"
      onClick={() => setTab(k)}
      className={cx(
        "h-8 border-r border-[#1e222d] px-3 text-[12px] hover:bg-[#0b0b0b]",
        tab === k && "bg-[#0b0b0b] text-[#d1d4dc]"
      )}
    >
      {label}
    </button>
  );

  return (
    <div className="h-full border border-[#1e222d] bg-[#111418]">
      <div className="flex h-8 items-center border-b border-[#1e222d] text-[12px] text-[#8b949e]">
        {tabBtn("positions", `Open Positions (${positions.length})`)}
        {tabBtn("orders", `Pending Orders (${orders.length})`)}
        {tabBtn("history", `History (${history.length})`)}
        <div className="ml-auto px-2 font-mono">{symbol}</div>
      </div>

      {tab === "positions" && (
        <div className="h-[calc(100%-32px)] overflow-auto">
          <div className="grid grid-cols-[150px_74px_58px_58px_1fr_1fr_1fr_70px] gap-x-2 border-b border-[#1e222d] px-2 py-1 text-[11px] text-[#8b949e]">
            <div>Time</div>
            <div>Symbol</div>
            <div className="text-right">Side</div>
            <div className="text-right">Lots</div>
            <div className="text-right">Open</div>
            <div className="text-right">Now</div>
            <div className="text-right">P/L</div>
            <div className="text-right">Close</div>
          </div>
          {positions.length === 0 ? (
            <div className="px-2 py-2 text-[12px] text-[#8b949e]">No open positions.</div>
          ) : (
            positions
              .slice()
              .reverse()
              .map((p) => {
                const px = prices[p.symbol];
                const pnl = calcUnrealizedPnlUsd(p, px);
                const nowPx =
                  px && p.side === "BUY" ? px.bid : px && p.side === "SELL" ? px.ask : undefined;
                return (
                  <div
                    key={p.id}
                    className="grid grid-cols-[150px_74px_58px_58px_1fr_1fr_1fr_70px] items-center gap-x-2 border-b border-[#0f1218] px-2 py-1 text-[12px]"
                  >
                    <div className="font-mono text-[#8b949e]">{new Date(p.openTime).toLocaleString()}</div>
                    <div className="font-mono">{p.symbol}</div>
                    <div className={cx("text-right font-mono", p.side === "BUY" ? "text-[#089981]" : "text-[#f23645]")}>
                      {p.side}
                    </div>
                    <div className="text-right font-mono">{p.lots.toFixed(2)}</div>
                    <div className="text-right font-mono">{fmtPrice(p.symbol, p.openPrice)}</div>
                    <div className="text-right font-mono">{nowPx != null ? fmtPrice(p.symbol, nowPx) : "--"}</div>
                    <div className={cx("text-right font-mono", pnl >= 0 ? "text-[#089981]" : "text-[#f23645]")}>
                      {pnl >= 0 ? "+" : "-"}${fmtMoney(Math.abs(pnl))}
                    </div>
                    <div className="text-right">
                      <button
                        className="h-7 w-[64px] border border-[#1e222d] bg-[#050505] font-mono text-[11px] text-[#d1d4dc] hover:bg-[#0b0b0b]"
                        onClick={() => onClosePosition(p.id, "MANUAL")}
                      >
                        CLOSE
                      </button>
                    </div>
                  </div>
                );
              })
          )}
        </div>
      )}

      {tab === "orders" && (
        <div className="h-[calc(100%-32px)] overflow-auto">
          <div className="grid grid-cols-[150px_74px_58px_58px_1fr_1fr_70px] gap-x-2 border-b border-[#1e222d] px-2 py-1 text-[11px] text-[#8b949e]">
            <div>Time</div>
            <div>Symbol</div>
            <div className="text-right">Side</div>
            <div className="text-right">Lots</div>
            <div className="text-right">Limit</div>
            <div className="text-right">Now</div>
            <div className="text-right">Cancel</div>
          </div>
          {orders.length === 0 ? (
            <div className="px-2 py-2 text-[12px] text-[#8b949e]">No pending orders.</div>
          ) : (
            orders
              .slice()
              .reverse()
              .map((o) => {
                const px = prices[o.symbol];
                return (
                  <div
                    key={o.id}
                    className="grid grid-cols-[150px_74px_58px_58px_1fr_1fr_70px] items-center gap-x-2 border-b border-[#0f1218] px-2 py-1 text-[12px]"
                  >
                    <div className="font-mono text-[#8b949e]">{new Date(o.createdTime).toLocaleString()}</div>
                    <div className="font-mono">{o.symbol}</div>
                    <div className={cx("text-right font-mono", o.side === "BUY" ? "text-[#089981]" : "text-[#f23645]")}>
                      {o.side}
                    </div>
                    <div className="text-right font-mono">{o.lots.toFixed(2)}</div>
                    <div className="text-right font-mono">{fmtPrice(o.symbol, o.limitPrice)}</div>
                    <div className="text-right font-mono">{px ? fmtPrice(o.symbol, px.mid) : "--"}</div>
                    <div className="text-right">
                      <button
                        className="h-7 w-[64px] border border-[#1e222d] bg-[#050505] font-mono text-[11px] text-[#d1d4dc] hover:bg-[#0b0b0b]"
                        onClick={() => onCancelOrder(o.id)}
                      >
                        CANCEL
                      </button>
                    </div>
                  </div>
                );
              })
          )}
        </div>
      )}

      {tab === "history" && (
        <div className="h-[calc(100%-32px)] overflow-auto">
          <div className="grid grid-cols-[150px_74px_58px_58px_1fr_1fr_1fr_90px] gap-x-2 border-b border-[#1e222d] px-2 py-1 text-[11px] text-[#8b949e]">
            <div>Time</div>
            <div>Symbol</div>
            <div className="text-right">Side</div>
            <div className="text-right">Lots</div>
            <div className="text-right">Open</div>
            <div className="text-right">Close</div>
            <div className="text-right">P/L</div>
            <div className="text-right">Reason</div>
          </div>
          {history.length === 0 ? (
            <div className="px-2 py-2 text-[12px] text-[#8b949e]">No history yet.</div>
          ) : (
            history
              .slice()
              .reverse()
              .map((h) => (
                <div
                  key={h.id}
                  className="grid grid-cols-[150px_74px_58px_58px_1fr_1fr_1fr_90px] items-center gap-x-2 border-b border-[#0f1218] px-2 py-1 text-[12px]"
                >
                  <div className="font-mono text-[#8b949e]">{new Date(h.closeTime).toLocaleString()}</div>
                  <div className="font-mono">{h.symbol}</div>
                  <div className={cx("text-right font-mono", h.side === "BUY" ? "text-[#089981]" : "text-[#f23645]")}>
                    {h.side}
                  </div>
                  <div className="text-right font-mono">{h.lots.toFixed(2)}</div>
                  <div className="text-right font-mono">{fmtPrice(h.symbol, h.openPrice)}</div>
                  <div className="text-right font-mono">{fmtPrice(h.symbol, h.closePrice)}</div>
                  <div className={cx("text-right font-mono", h.pnl >= 0 ? "text-[#089981]" : "text-[#f23645]")}>
                    {h.pnl >= 0 ? "+" : "-"}${fmtMoney(Math.abs(h.pnl))}
                  </div>
                  <div className="text-right font-mono text-[#8b949e]">{h.reason}</div>
                </div>
              ))
          )}
        </div>
      )}
    </div>
  );
}

