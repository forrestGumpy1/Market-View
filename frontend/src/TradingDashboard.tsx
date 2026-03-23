import { useEffect, useMemo, useRef, useState } from "react";
import type { SymbolCode, Position, Side } from "./utils/MarginEngine";
import {
  CONTRACT_SIZE,
  calcAccountMetrics,
  calcMarginRequiredUsd,
  calcUnrealizedPnlUsd,
  shouldStopOut,
} from "./utils/MarginEngine";
import { useThrottledPriceStream } from "./hooks/useThrottledPriceStream";
import type { PriceViewWithDir } from "./hooks/useThrottledPriceStream";
import MarketWatch from "./components/MarketWatch";
import ChartPane from "./components/ChartPane";
import BottomTabs, { type ClosedTrade, type PendingOrder } from "./components/BottomTabs";
import FundsModal, { type FundsTx } from "./components/FundsModal";
import { BarsStore, TFS, type Tf, upsertBar } from "./utils/bars";
import { cx, fmt2, fmtMoney, fmtPrice, rid } from "./utils/terminalFormat";

const SYMBOLS: readonly SymbolCode[] = ["XAUUSD", "EURUSD", "GBPUSD", "BTCUSD"] as const;

function wsBaseDefault() {
  return import.meta.env.VITE_WS_BASE || "ws://127.0.0.1:3001/ws";
}

type Account = {
  id: string;
  name: string;
  balance: number;
  positions: Position[];
  orders: PendingOrder[];
  history: ClosedTrade[];
  txs: FundsTx[];
};

export default function TradingDashboard() {
  const [selected, setSelected] = useState<SymbolCode>("XAUUSD");
  const [tf, setTf] = useState<Tf>("1m");
  const [showMA20, setShowMA20] = useState(true);
  const [showMA50, setShowMA50] = useState(false);
  const [showRSI, setShowRSI] = useState(true);
  const [transparent, setTransparent] = useState(true);

  const [leverage, setLeverage] = useState(500);
  const [orderType, setOrderType] = useState<"market" | "limit">("market");
  const [lots, setLots] = useState("0.10");
  const [limitPrice, setLimitPrice] = useState("");
  const [sl, setSl] = useState("");
  const [tp, setTp] = useState("");

  const [fundsOpen, setFundsOpen] = useState(false);

  const [accounts, setAccounts] = useState<Record<string, Account>>(() => {
    const mk = (id: string, name: string): Account => ({
      id,
      name,
      balance: 10_000,
      positions: [],
      orders: [],
      history: [],
      txs: [{ id: rid("tx"), time: Date.now(), kind: "DEPOSIT", amount: 10_000, status: "DONE" }],
    });
    return { demo: mk("demo", "Demo $10,000"), demo2: mk("demo2", "Demo $10,000 (Alt)") };
  });
  const [activeAccountId, setActiveAccountId] = useState<string>("demo");
  const acct = accounts[activeAccountId];

  const wsBase = wsBaseDefault();
  const { connected, prices } = useThrottledPriceStream({
    url: `${wsBase}?symbols=${SYMBOLS.join(",")}`,
    flushMs: 200, // UI throttling: 5 renders/sec even if feed is 50+ ticks/sec
    symbols: SYMBOLS,
  });

  // Bars store: updated on each throttled flush (small, predictable).
  const barsStoreRef = useRef<BarsStore>(
    Object.fromEntries(SYMBOLS.map((s) => [s, {}])) as unknown as BarsStore
  );

  useEffect(() => {
    for (const sym of SYMBOLS) {
      const p = prices[sym];
      if (!p) continue;
      if (!barsStoreRef.current[sym]) barsStoreRef.current[sym] = {};
      for (const t of TFS) {
        if (!barsStoreRef.current[sym][t]) barsStoreRef.current[sym][t] = { bars: [], cur: null };
        upsertBar(barsStoreRef.current[sym][t]!, p.t, t, p.mid);
      }
    }
  }, [prices]);

  const metrics = useMemo(() => {
    return calcAccountMetrics({ balance: acct.balance, positions: acct.positions, prices, leverage });
  }, [acct.balance, acct.positions, prices, leverage]);

  // Demo execution engine: Limit fills + SL/TP + Stop-out (<30% ML).
  useEffect(() => {
    setAccounts((prev) => {
      const cur = prev[activeAccountId];
      if (!cur) return prev;

      const next: Account = {
        ...cur,
        positions: cur.positions.slice(),
        orders: cur.orders.slice(),
        history: cur.history.slice(),
      };

      const closePos = (pos: Position, reason: ClosedTrade["reason"]) => {
        const px = prices[pos.symbol];
        if (!px) return;
        const closePrice = pos.side === "BUY" ? px.bid : px.ask;
        const pnl =
          (pos.side === "BUY" ? closePrice - pos.openPrice : pos.openPrice - closePrice) *
          pos.lots *
          CONTRACT_SIZE[pos.symbol];
        next.balance = fmt2(next.balance + pnl);
        next.positions = next.positions.filter((p) => p.id !== pos.id);
        next.history.push({
          id: rid("h"),
          symbol: pos.symbol,
          side: pos.side,
          lots: pos.lots,
          openTime: pos.openTime,
          closeTime: Date.now(),
          openPrice: pos.openPrice,
          closePrice,
          pnl,
          reason,
        });
      };

      // 1) SL/TP
      for (const pos of next.positions.slice()) {
        const px = prices[pos.symbol];
        if (!px) continue;
        if (pos.side === "BUY") {
          if (pos.sl != null && px.bid <= pos.sl) closePos(pos, "SL");
          else if (pos.tp != null && px.bid >= pos.tp) closePos(pos, "TP");
        } else {
          if (pos.sl != null && px.ask >= pos.sl) closePos(pos, "SL");
          else if (pos.tp != null && px.ask <= pos.tp) closePos(pos, "TP");
        }
      }

      // 2) Limits
      for (const ord of next.orders.slice()) {
        const px = prices[ord.symbol];
        if (!px) continue;
        const hit = ord.side === "BUY" ? px.ask <= ord.limitPrice : px.bid >= ord.limitPrice;
        if (!hit) continue;

        const m = calcAccountMetrics({ balance: next.balance, positions: next.positions, prices, leverage });
        const marginReq = calcMarginRequiredUsd({
          symbol: ord.symbol,
          lots: ord.lots,
          midPrice: px.mid,
          leverage,
        });
        if (m.freeMargin < marginReq) continue;

        const execPrice = ord.side === "BUY" ? px.ask : px.bid;
        next.orders = next.orders.filter((o) => o.id !== ord.id);
        next.positions.push({
          id: rid("p"),
          symbol: ord.symbol,
          side: ord.side,
          lots: ord.lots,
          openTime: Date.now(),
          openPrice: execPrice,
          sl: ord.sl ?? null,
          tp: ord.tp ?? null,
        });
      }

      // 3) Stop-out worker (close most losing)
      const m2 = calcAccountMetrics({ balance: next.balance, positions: next.positions, prices, leverage });
      if (shouldStopOut(m2) && next.positions.length > 0) {
        let worst: Position | null = null;
        let worstPnl = 0;
        for (const p of next.positions) {
          const pnl = calcUnrealizedPnlUsd(p, prices[p.symbol]);
          if (!worst || pnl < worstPnl) {
            worst = p;
            worstPnl = pnl;
          }
        }
        if (worst) closePos(worst, "STOP_OUT");
      }

      return { ...prev, [activeAccountId]: next };
    });
  }, [prices, activeAccountId, leverage]);

  const openOrder = (side: Side) => {
    const sym = selected;
    const px = prices[sym];
    if (!px) return;
    const lotsNum = Math.max(0.01, Number.parseFloat(lots) || 0);
    const slNum = sl.trim() ? Number.parseFloat(sl) : null;
    const tpNum = tp.trim() ? Number.parseFloat(tp) : null;

    setAccounts((prev) => {
      const cur = prev[activeAccountId];
      if (!cur) return prev;
      const m = calcAccountMetrics({ balance: cur.balance, positions: cur.positions, prices, leverage });
      const marginReq = calcMarginRequiredUsd({ symbol: sym, lots: lotsNum, midPrice: px.mid, leverage });
      if (m.freeMargin < marginReq) return prev;

      if (orderType === "limit") {
        const lim = Number.parseFloat(limitPrice);
        if (!Number.isFinite(lim) || lim <= 0) return prev;
        const o: PendingOrder = {
          id: rid("o"),
          createdTime: Date.now(),
          symbol: sym,
          side,
          lots: lotsNum,
          limitPrice: lim,
          sl: slNum,
          tp: tpNum,
        };
        return { ...prev, [activeAccountId]: { ...cur, orders: cur.orders.concat(o) } };
      }

      const execPrice = side === "BUY" ? px.ask : px.bid;
      const p: Position = {
        id: rid("p"),
        symbol: sym,
        side,
        lots: lotsNum,
        openTime: Date.now(),
        openPrice: execPrice,
        sl: slNum,
        tp: tpNum,
      };
      return { ...prev, [activeAccountId]: { ...cur, positions: cur.positions.concat(p) } };
    });
  };

  const closePosition = (id: string, reason: ClosedTrade["reason"] = "MANUAL") => {
    setAccounts((prev) => {
      const cur = prev[activeAccountId];
      if (!cur) return prev;
      const pos = cur.positions.find((p) => p.id === id);
      if (!pos) return prev;
      const px = prices[pos.symbol];
      if (!px) return prev;
      const closePrice = pos.side === "BUY" ? px.bid : px.ask;
      const pnl =
        (pos.side === "BUY" ? closePrice - pos.openPrice : pos.openPrice - closePrice) *
        pos.lots *
        CONTRACT_SIZE[pos.symbol];
      const next: Account = {
        ...cur,
        balance: fmt2(cur.balance + pnl),
        positions: cur.positions.filter((p) => p.id !== id),
        history: cur.history.concat({
          id: rid("h"),
          symbol: pos.symbol,
          side: pos.side,
          lots: pos.lots,
          openTime: pos.openTime,
          closeTime: Date.now(),
          openPrice: pos.openPrice,
          closePrice,
          pnl,
          reason,
        }),
      };
      return { ...prev, [activeAccountId]: next };
    });
  };

  const cancelOrder = (id: string) => {
    setAccounts((prev) => {
      const cur = prev[activeAccountId];
      if (!cur) return prev;
      return { ...prev, [activeAccountId]: { ...cur, orders: cur.orders.filter((o) => o.id !== id) } };
    });
  };

  const deposit = (amount: number) => {
    if (!Number.isFinite(amount) || amount <= 0) return;
    setAccounts((prev) => {
      const cur = prev[activeAccountId];
      if (!cur) return prev;
      const tx: FundsTx = { id: rid("tx"), time: Date.now(), kind: "DEPOSIT", amount: fmt2(amount), status: "DONE" };
      return { ...prev, [activeAccountId]: { ...cur, balance: fmt2(cur.balance + amount), txs: cur.txs.concat(tx) } };
    });
  };

  const withdraw = (amount: number) => {
    if (!Number.isFinite(amount) || amount <= 0) return;
    setAccounts((prev) => {
      const cur = prev[activeAccountId];
      if (!cur) return prev;
      if (cur.balance < amount) return prev;
      const tx: FundsTx = { id: rid("tx"), time: Date.now(), kind: "WITHDRAW", amount: fmt2(amount), status: "DONE" };
      return { ...prev, [activeAccountId]: { ...cur, balance: fmt2(cur.balance - amount), txs: cur.txs.concat(tx) } };
    });
  };

  const stopoutBanner = metrics.marginUsed > 0 && metrics.marginLevel < 50;

  return (
    <div className="h-full bg-[#050505] text-[#d1d4dc]">
      <div className="grid h-full grid-cols-[300px_1fr] grid-rows-[44px_1fr_270px] gap-2 p-2">
        {/* Header */}
        <div className="col-span-2 flex items-center justify-between border border-[#1e222d] bg-[#111418] px-3 text-[12px]">
          <div className="flex items-center gap-3">
            <div className="font-medium tracking-wide">Exness Pro (Demo)</div>
            <div className={cx("font-mono", connected ? "text-[#089981]" : "text-[#f23645]")}>
              {connected ? "CONNECTED" : "DISCONNECTED"}
            </div>
            {stopoutBanner && (
              <div className="border border-[#f23645] bg-[rgba(242,54,69,0.12)] px-2 py-[2px] font-mono text-[#f23645]">
                MARGIN RISK
              </div>
            )}
          </div>

          <div className="flex items-center gap-3">
            <div className="font-mono text-[#8b949e]">
              Bal <span className="text-[#d1d4dc]">${fmtMoney(metrics.balance)}</span>
            </div>
            <div className="font-mono text-[#8b949e]">
              Eq{" "}
              <span className={cx(metrics.unrealized >= 0 ? "text-[#089981]" : "text-[#f23645]")}>
                ${fmtMoney(metrics.equity)}
              </span>
            </div>
            <div className="font-mono text-[#8b949e]">
              ML{" "}
              <span className="text-[#d1d4dc]">
                {metrics.marginLevel === Number.POSITIVE_INFINITY ? "∞" : `${metrics.marginLevel.toFixed(0)}%`}
              </span>
            </div>

            <div className="flex items-center gap-2 border-l border-[#1e222d] pl-3">
              <div className="font-mono text-[#8b949e]">Account</div>
              <select
                className="h-8 border border-[#1e222d] bg-[#050505] px-2 font-mono text-[12px] text-[#d1d4dc] outline-none focus:border-[#2a2f37]"
                value={activeAccountId}
                onChange={(e) => setActiveAccountId(e.target.value)}
              >
                {Object.values(accounts).map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
              <button
                className="h-8 border border-[#1e222d] bg-[#050505] px-3 font-mono text-[12px] hover:bg-[#0b0b0b]"
                onClick={() => setFundsOpen(true)}
              >
                Funds
              </button>
            </div>
          </div>
        </div>

        {/* Left sidebar */}
        <div className="row-span-2">
          <MarketWatch symbols={SYMBOLS} selected={selected} onSelect={setSelected} prices={prices} />
        </div>

        {/* Center chart */}
        <div className="relative">
          <div className="mb-2 flex flex-wrap items-center justify-between border border-[#1e222d] bg-[#111418] px-2 py-1 text-[12px]">
            <div className="flex items-center gap-2">
              {TFS.map((t) => (
                <button
                  key={t}
                  className={cx(
                    "h-7 border border-[#1e222d] bg-[#050505] px-2 font-mono hover:bg-[#0b0b0b]",
                    tf === t && "border-[#2a2f37] bg-[#0b0b0b]"
                  )}
                  onClick={() => setTf(t)}
                >
                  {t}
                </button>
              ))}
              <div className="mx-1 h-6 w-px bg-[#1e222d]" />
              <button
                className={cx(
                  "h-7 border border-[#1e222d] bg-[#050505] px-2 font-mono hover:bg-[#0b0b0b]",
                  showMA20 && "border-[#2a2f37] bg-[#0b0b0b]"
                )}
                onClick={() => setShowMA20((v) => !v)}
              >
                MA20
              </button>
              <button
                className={cx(
                  "h-7 border border-[#1e222d] bg-[#050505] px-2 font-mono hover:bg-[#0b0b0b]",
                  showMA50 && "border-[#2a2f37] bg-[#0b0b0b]"
                )}
                onClick={() => setShowMA50((v) => !v)}
              >
                MA50
              </button>
              <button
                className={cx(
                  "h-7 border border-[#1e222d] bg-[#050505] px-2 font-mono hover:bg-[#0b0b0b]",
                  showRSI && "border-[#2a2f37] bg-[#0b0b0b]"
                )}
                onClick={() => setShowRSI((v) => !v)}
              >
                RSI
              </button>
            </div>

            <div className="flex items-center gap-2">
              <div className="font-mono text-[#8b949e]">Leverage</div>
              <input
                type="range"
                min={1}
                max={2000}
                step={1}
                value={leverage}
                onChange={(e) => setLeverage(Number.parseInt(e.target.value, 10))}
                className="h-7 w-[200px]"
              />
              <div className="w-[70px] text-right font-mono">1:{leverage}</div>
              <button
                className={cx(
                  "h-7 border border-[#1e222d] bg-[#050505] px-2 font-mono hover:bg-[#0b0b0b]",
                  transparent && "border-[#2a2f37] bg-[#0b0b0b]"
                )}
                onClick={() => setTransparent((v) => !v)}
              >
                BG
              </button>
            </div>
          </div>

          <div className="relative h-[calc(100%-44px)]">
            <ChartPane
              symbol={selected}
              tf={tf}
              barsStoreRef={barsStoreRef}
              prices={prices}
              showMA20={showMA20}
              showMA50={showMA50}
              showRSI={showRSI}
              transparent={transparent}
            />

            {/* One-click overlay */}
            <div className="pointer-events-none absolute right-3 top-14 w-[320px] border border-[#1e222d] bg-[rgba(17,20,24,0.92)] p-3">
              <div className="pointer-events-auto">
                <div className="mb-2 flex items-center justify-between text-[12px]">
                  <div className="font-medium tracking-wide">One‑Click</div>
                  <div className="font-mono text-[#8b949e]">1 lot = {CONTRACT_SIZE[selected]}{selected === "XAUUSD" ? " oz" : ""}</div>
                </div>

                <div className="grid grid-cols-[72px_1fr] items-center gap-2 text-[12px]">
                  <div className="text-[#8b949e]">Type</div>
                  <select
                    className="h-8 border border-[#1e222d] bg-[#050505] px-2 font-mono text-[12px] outline-none focus:border-[#2a2f37]"
                    value={orderType}
                    onChange={(e) => setOrderType(e.target.value as any)}
                  >
                    <option value="market">Market</option>
                    <option value="limit">Limit</option>
                  </select>

                  <div className="text-[#8b949e]">Lots</div>
                  <input
                    value={lots}
                    onChange={(e) => setLots(e.target.value)}
                    inputMode="decimal"
                    className="h-8 border border-[#1e222d] bg-[#050505] px-2 font-mono outline-none focus:border-[#2a2f37]"
                  />

                  <div className="text-[#8b949e]">Limit</div>
                  <input
                    value={limitPrice}
                    onChange={(e) => setLimitPrice(e.target.value)}
                    disabled={orderType !== "limit"}
                    placeholder={prices[selected] ? fmtPrice(selected, prices[selected]!.mid) : ""}
                    inputMode="decimal"
                    className={cx(
                      "h-8 border border-[#1e222d] bg-[#050505] px-2 font-mono outline-none focus:border-[#2a2f37]",
                      orderType !== "limit" && "opacity-50"
                    )}
                  />

                  <div className="text-[#8b949e]">SL</div>
                  <input
                    value={sl}
                    onChange={(e) => setSl(e.target.value)}
                    inputMode="decimal"
                    className="h-8 border border-[#1e222d] bg-[#050505] px-2 font-mono outline-none focus:border-[#2a2f37]"
                  />

                  <div className="text-[#8b949e]">TP</div>
                  <input
                    value={tp}
                    onChange={(e) => setTp(e.target.value)}
                    inputMode="decimal"
                    className="h-8 border border-[#1e222d] bg-[#050505] px-2 font-mono outline-none focus:border-[#2a2f37]"
                  />
                </div>

                <div className="mt-2 grid grid-cols-2 gap-2">
                  <button
                    className="h-9 bg-[#089981] px-2 text-[12px] font-medium text-[#050505] hover:brightness-110"
                    onClick={() => openOrder("BUY")}
                  >
                    BUY
                  </button>
                  <button
                    className="h-9 bg-[#f23645] px-2 text-[12px] font-medium text-[#050505] hover:brightness-110"
                    onClick={() => openOrder("SELL")}
                  >
                    SELL
                  </button>
                </div>

                <div className="mt-2 text-[11px] text-[#8b949e]">
                  XAUUSD margin: (Price × Lots × 100) / Leverage.
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Bottom panel */}
        <div className="col-span-2">
          <BottomTabs
            symbol={selected}
            prices={prices}
            positions={acct.positions}
            orders={acct.orders}
            history={acct.history}
            onClosePosition={closePosition}
            onCancelOrder={cancelOrder}
          />
        </div>
      </div>

      <FundsModal
        open={fundsOpen}
        onClose={() => setFundsOpen(false)}
        onDeposit={deposit}
        onWithdraw={withdraw}
        txs={acct.txs}
      />
    </div>
  );
}
