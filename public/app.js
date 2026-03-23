(function () {
  const e = React.createElement;

  const SYMBOLS = ["XAUUSD", "EURUSD", "GBPUSD", "BTCUSD"];
  const DEFAULT_DEMO_BALANCE = 10000;
  const DEFAULT_LEVERAGE = 200;

  const CONTRACT_SIZE = {
    XAUUSD: 100, // 1 lot = 100 ounces
    EURUSD: 100000,
    GBPUSD: 100000,
    BTCUSD: 1,
  };

  function fmtPrice(sym, n) {
    const digits = sym === "EURUSD" || sym === "GBPUSD" ? 5 : 2;
    return Number(n).toFixed(digits);
  }

  function fmtMoney(n) {
    const v = Number(n);
    const sign = v < 0 ? "-" : "";
    const abs = Math.abs(v);
    return sign + abs.toFixed(2);
  }

  function dirClass(dir) {
    if (dir === "up") return "up";
    if (dir === "down") return "down";
    return "flat";
  }

  function sideSign(side) {
    return side === "buy" ? 1 : -1;
  }

  function clampNum(n, min, max) {
    return Math.max(min, Math.min(max, n));
  }

  function parseNum(v) {
    const n = Number(String(v || "").trim());
    return Number.isFinite(n) ? n : null;
  }

  function spreadText(sym, bid, ask) {
    const sp = Math.max(0, ask - bid);
    if (sym === "EURUSD" || sym === "GBPUSD") return (sp * 10000).toFixed(1); // pips
    return sp.toFixed(2); // $
  }

  function useThrottledPrices(flushMs) {
    const [connected, setConnected] = React.useState(false);
    const [prices, setPrices] = React.useState(null);
    const bufRef = React.useRef(new Map());
    const lastMidRef = React.useRef(new Map());

    React.useEffect(() => {
      const wsUrl = "ws://" + location.host + "/ws?symbols=" + SYMBOLS.join(",");
      const ws = new WebSocket(wsUrl);

      ws.onopen = () => setConnected(true);
      ws.onclose = () => setConnected(false);
      ws.onerror = () => setConnected(false);
      ws.onmessage = (evt) => {
        let parsed;
        try {
          parsed = JSON.parse(evt.data);
        } catch {
          return;
        }
        if (!parsed || typeof parsed !== "object") return;
        if (parsed.type) return;
        if (!parsed.s || !parsed.t) return;
        bufRef.current.set(parsed.s, parsed);
      };

      const timer = setInterval(() => {
        if (bufRef.current.size === 0) return;
        const next = {};
        for (const sym of SYMBOLS) {
          const u = bufRef.current.get(sym);
          if (!u) continue;
          const mid = (u.bid + u.ask) / 2;
          const prev = lastMidRef.current.get(sym);
          const dir = prev == null ? "flat" : mid > prev ? "up" : mid < prev ? "down" : "flat";
          lastMidRef.current.set(sym, mid);
          next[sym] = { ...u, mid, dir };
        }
        bufRef.current.clear();
        setPrices((p) => Object.assign({}, p || {}, next));
      }, flushMs);

      return () => {
        clearInterval(timer);
        try {
          ws.close();
        } catch {}
      };
    }, [flushMs]);

    return { connected, prices };
  }

  function calcPositionUnrealized(pos, price) {
    const qty = pos.lots * CONTRACT_SIZE[pos.symbol];
    const mark = pos.side === "buy" ? price.bid : price.ask; // conservative mark
    return (mark - pos.openPrice) * qty * sideSign(pos.side);
  }

  function calcMarginRequired(pos, price, leverage) {
    const qty = pos.lots * CONTRACT_SIZE[pos.symbol];
    const notional = qty * price.mid; // USD quote for our symbols
    return notional / leverage;
  }

  function computeAccount(state, prices) {
    const balance = state.balance;
    let unrealized = 0;
    let marginUsed = 0;
    for (const p of state.positions) {
      const px = prices && prices[p.symbol];
      if (!px) continue;
      unrealized += calcPositionUnrealized(p, px);
      marginUsed += calcMarginRequired(p, px, state.leverage);
    }
    const equity = balance + unrealized;
    const freeMargin = equity - marginUsed;
    const marginLevel = marginUsed > 0 ? (equity / marginUsed) * 100 : Infinity;
    return { balance, equity, freeMargin, marginUsed, unrealized, marginLevel };
  }

  function calcMA(bars, period) {
    if (!bars || bars.length < period) return [];
    const out = [];
    let sum = 0;
    for (let i = 0; i < bars.length; i++) {
      const c = bars[i].close;
      sum += c;
      if (i >= period) sum -= bars[i - period].close;
      if (i >= period - 1) out.push({ time: bars[i].time, value: sum / period });
    }
    return out;
  }

  function calcRSI(bars, period) {
    if (!bars || bars.length < period + 2) return [];
    const out = [];
    let gain = 0;
    let loss = 0;
    for (let i = 1; i <= period; i++) {
      const ch = bars[i].close - bars[i - 1].close;
      if (ch >= 0) gain += ch;
      else loss += -ch;
    }
    let avgGain = gain / period;
    let avgLoss = loss / period;
    let rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
    out.push({ time: bars[period].time, value: 100 - 100 / (1 + rs) });
    for (let i = period + 1; i < bars.length; i++) {
      const ch = bars[i].close - bars[i - 1].close;
      const g = ch > 0 ? ch : 0;
      const l = ch < 0 ? -ch : 0;
      avgGain = (avgGain * (period - 1) + g) / period;
      avgLoss = (avgLoss * (period - 1) + l) / period;
      rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
      out.push({ time: bars[i].time, value: 100 - 100 / (1 + rs) });
    }
    return out;
  }

  function maybeTriggerSlTp(state, prices) {
    const closed = [];
    const keep = [];
    for (const pos of state.positions) {
      const px = prices && prices[pos.symbol];
      if (!px) {
        keep.push(pos);
        continue;
      }
      const bid = px.bid;
      const ask = px.ask;
      const sl = pos.sl;
      const tp = pos.tp;

      let shouldClose = false;
      let closeReason = "";
      let closePrice = null;

      if (pos.side === "buy") {
        if (sl != null && bid <= sl) {
          shouldClose = true;
          closeReason = "SL";
          closePrice = bid;
        } else if (tp != null && bid >= tp) {
          shouldClose = true;
          closeReason = "TP";
          closePrice = bid;
        }
      } else {
        if (sl != null && ask >= sl) {
          shouldClose = true;
          closeReason = "SL";
          closePrice = ask;
        } else if (tp != null && ask <= tp) {
          shouldClose = true;
          closeReason = "TP";
          closePrice = ask;
        }
      }

      if (!shouldClose) {
        keep.push(pos);
        continue;
      }

      const qty = pos.lots * CONTRACT_SIZE[pos.symbol];
      const pnl = (closePrice - pos.openPrice) * qty * sideSign(pos.side);
      closed.push({
        ...pos,
        closePrice,
        closeReason,
        pnl,
        closedAt: Date.now(),
      });
    }

    if (closed.length === 0) return state;

    let next = { ...state, positions: keep.slice() };
    for (const t of closed) {
      next = {
        ...next,
        balance: next.balance + t.pnl,
        history: [t, ...next.history].slice(0, 200),
      };
    }
    return next;
  }

  function maybeFillPendingOrders(state, prices) {
    const filled = [];
    const keep = [];
    for (const o of state.pending) {
      const px = prices && prices[o.symbol];
      if (!px) {
        keep.push(o);
        continue;
      }
      const bid = px.bid;
      const ask = px.ask;
      let canFill = false;
      let fillPrice = null;

      if (o.side === "buy") {
        if (ask <= o.limitPrice) {
          canFill = true;
          fillPrice = ask;
        }
      } else {
        if (bid >= o.limitPrice) {
          canFill = true;
          fillPrice = bid;
        }
      }

      if (!canFill) {
        keep.push(o);
        continue;
      }

      filled.push({ ...o, fillPrice, filledAt: Date.now() });
    }

    if (filled.length === 0) return state;

    let next = { ...state, pending: keep.slice() };
    for (const f of filled) {
      const pos = {
        id: "pos_" + Math.random().toString(16).slice(2),
        symbol: f.symbol,
        side: f.side,
        lots: f.lots,
        openPrice: f.fillPrice,
        openedAt: f.filledAt,
        sl: f.sl,
        tp: f.tp,
      };
      next = { ...next, positions: [pos, ...next.positions].slice(0, 100) };
    }
    return next;
  }

  function stopOutWorker(state, prices) {
    // Auto close the most losing position if Margin Level < 30%
    let cur = state;
    for (let i = 0; i < 20; i++) {
      const acct = computeAccount(cur, prices || {});
      if (acct.marginUsed <= 0) break;
      if (acct.marginLevel >= 30) break;
      if (!cur.positions.length) break;

      let worst = null;
      let worstPnl = Infinity;
      for (const pos of cur.positions) {
        const px = prices && prices[pos.symbol];
        if (!px) continue;
        const pnl = calcPositionUnrealized(pos, px);
        if (pnl < worstPnl) {
          worstPnl = pnl;
          worst = pos;
        }
      }
      if (!worst) break;
      const px = prices[worst.symbol];
      const closePrice = worst.side === "buy" ? px.bid : px.ask;
      const qty = worst.lots * CONTRACT_SIZE[worst.symbol];
      const pnl = (closePrice - worst.openPrice) * qty * sideSign(worst.side);
      const trade = { ...worst, closePrice, closeReason: "STOPOUT", pnl, closedAt: Date.now() };
      cur = {
        ...cur,
        balance: cur.balance + pnl,
        positions: cur.positions.filter((p) => p.id !== worst.id),
        history: [trade, ...cur.history].slice(0, 200),
      };
    }
    return cur;
  }

  function useDemoAccount(prices) {
    const [demo, setDemo] = React.useState(() => ({
      balance: DEFAULT_DEMO_BALANCE,
      leverage: DEFAULT_LEVERAGE,
      positions: [],
      pending: [],
      history: [],
    }));

    React.useEffect(() => {
      if (!prices) return;
      setDemo((cur) => {
        let next = maybeFillPendingOrders(cur, prices);
        next = maybeTriggerSlTp(next, prices);
        next = stopOutWorker(next, prices);
        return next;
      });
    }, [prices]);

    return { demo, setDemo };
  }

  function MarketWatch(props) {
    const { prices, selected, onSelect } = props;
    const [flash, setFlash] = React.useState({});
    const lastRef = React.useRef({});

    React.useEffect(() => {
      if (!prices) return;
      const last = lastRef.current;
      const nextFlash = {};
      for (const s of SYMBOLS) {
        const p = prices[s];
        if (!p) continue;
        const prev = last[s];
        if (prev) {
          const bidDir = p.bid > prev.bid ? "up" : p.bid < prev.bid ? "down" : null;
          const askDir = p.ask > prev.ask ? "up" : p.ask < prev.ask ? "down" : null;
          if (bidDir) nextFlash[s + ":bid"] = bidDir;
          if (askDir) nextFlash[s + ":ask"] = askDir;
        }
        last[s] = { bid: p.bid, ask: p.ask };
      }
      if (Object.keys(nextFlash).length) {
        setFlash((cur) => Object.assign({}, cur, nextFlash));
        setTimeout(() => {
          setFlash((cur) => {
            const copy = Object.assign({}, cur);
            for (const k of Object.keys(nextFlash)) delete copy[k];
            return copy;
          });
        }, 150);
      }
    }, [prices]);

    const rows = SYMBOLS.map((s) => {
      const p = prices && prices[s];
      return {
        s,
        bid: p ? fmtPrice(s, p.bid) : "--",
        ask: p ? fmtPrice(s, p.ask) : "--",
        spread: p ? spreadText(s, p.bid, p.ask) : "--",
        dir: p ? p.dir : "flat",
      };
    });

    return e(
      "div",
      { className: "panel", style: { gridRow: "2 / 4", gridColumn: "1 / 2" } },
      e("div", { className: "panelHeader" }, "Market Watch"),
      e(
        "div",
        { className: "mwHead mono" },
        e("div", null, "Symbol"),
        e("div", { className: "right" }, "Bid"),
        e("div", { className: "right" }, "Ask"),
        e("div", { className: "right" }, "Spread")
      ),
      e(
        "div",
        null,
        rows.map((r) =>
          e(
            "button",
            {
              key: r.s,
              className: "mwRow" + (r.s === selected ? " sel" : ""),
              onClick: () => onSelect(r.s),
            },
            e("div", { style: { fontWeight: 700, letterSpacing: "0.02em" } }, r.s),
            e(
              "div",
              {
                className:
                  "right mono " +
                  (flash[r.s + ":bid"] === "up"
                    ? "flashUp"
                    : flash[r.s + ":bid"] === "down"
                      ? "flashDown"
                      : "") +
                  " " +
                  dirClass(r.dir),
              },
              r.bid
            ),
            e(
              "div",
              {
                className:
                  "right mono " +
                  (flash[r.s + ":ask"] === "up"
                    ? "flashUp"
                    : flash[r.s + ":ask"] === "down"
                      ? "flashDown"
                      : "") +
                  " " +
                  dirClass(r.dir),
              },
              r.ask
            ),
            e("div", { className: "right mono muted" }, r.spread)
          )
        )
      )
    );
  }

  function ChartPanel(props) {
    const { symbol, prices, demo, setDemo } = props;
    const elRef = React.useRef(null);
    const chartRef = React.useRef(null);
    const seriesRef = React.useRef(null);
    const ma20Ref = React.useRef(null);
    const ma50Ref = React.useRef(null);
    const rsiRef = React.useRef(null);
    const barsRef = React.useRef({}); // symbol -> tfSec -> { bars: [], cur: {time,open,high,low,close} }
    const priceLinesRef = React.useRef([]);
    const [tf, setTf] = React.useState(60); // seconds
    const [showMA20, setShowMA20] = React.useState(true);
    const [showMA50, setShowMA50] = React.useState(false);
    const [showRSI, setShowRSI] = React.useState(true);
    const [transparent, setTransparent] = React.useState(true);
    const [ohlcText, setOhlcText] = React.useState("");

    const [lots, setLots] = React.useState("0.10");
    const [limit, setLimit] = React.useState("");
    const [sl, setSl] = React.useState("");
    const [tp, setTp] = React.useState("");

    React.useEffect(() => {
      if (!elRef.current || !window.LightweightCharts) return;
      const chart = LightweightCharts.createChart(elRef.current, {
        autoSize: true,
        layout: {
          background: {
            type: LightweightCharts.ColorType.Solid,
            color: "rgba(0,0,0,0)",
          },
          textColor: "#d1d4dc",
          fontSize: 12,
          fontFamily:
            "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'JetBrains Mono', monospace",
        },
        grid: {
          vertLines: { color: "rgba(30,33,38,0.75)" },
          horzLines: { color: "rgba(30,33,38,0.75)" },
        },
        rightPriceScale: { borderColor: "#1e2126" },
        timeScale: { borderColor: "#1e2126" },
        crosshair: {
          vertLine: { color: "#2a2f37", width: 1, style: LightweightCharts.LineStyle.Solid },
          horzLine: { color: "#2a2f37", width: 1, style: LightweightCharts.LineStyle.Solid },
        },
        handleScale: false,
        handleScroll: true,
      });

      const series = chart.addCandlestickSeries({
        upColor: "#089981",
        downColor: "#f23645",
        borderVisible: true,
        wickVisible: true,
        borderUpColor: "#089981",
        borderDownColor: "#f23645",
        wickUpColor: "#089981",
        wickDownColor: "#f23645",
        priceLineVisible: true,
        lastValueVisible: true,
      });

      // Indicators (lightweight-charts doesn't ship indicators; we render them as series)
      const ma20 = chart.addLineSeries({ color: "rgba(209,212,220,0.85)", lineWidth: 1 });
      const ma50 = chart.addLineSeries({ color: "rgba(59,130,246,0.9)", lineWidth: 1 });
      const rsi = chart.addLineSeries({
        color: "rgba(209,212,220,0.8)",
        lineWidth: 1,
        priceScaleId: "rsi",
      });

      // Split-view effect using scale margins (upper: price, lower: RSI)
      chart.priceScale("right").applyOptions({
        scaleMargins: { top: 0.08, bottom: 0.28 },
      });
      chart.priceScale("rsi").applyOptions({
        scaleMargins: { top: 0.78, bottom: 0.02 },
        borderColor: "#1e222d",
      });
      rsi.priceScale().applyOptions({
        autoScale: false,
        visible: true,
      });

      chartRef.current = chart;
      seriesRef.current = series;
      ma20Ref.current = ma20;
      ma50Ref.current = ma50;
      rsiRef.current = rsi;

      // expose API
      window.__chartApi = chart;
      window.__series = series;
      window.__bars = barsRef.current;
      window.__ma20 = ma20;
      window.__ma50 = ma50;
      window.__rsi = rsi;

      return () => {
        try {
          chart.remove();
        } catch {}
        chartRef.current = null;
        seriesRef.current = null;
        ma20Ref.current = null;
        ma50Ref.current = null;
        rsiRef.current = null;
      };
    }, []);

    React.useEffect(() => {
      const chart = chartRef.current;
      if (!chart) return;
      chart.applyOptions({
        layout: {
          background: {
            type: LightweightCharts.ColorType.Solid,
            color: transparent ? "rgba(0,0,0,0)" : "rgba(5,5,5,1)",
          },
        },
      });
    }, [transparent]);

    React.useEffect(() => {
      if (ma20Ref.current) ma20Ref.current.applyOptions({ visible: !!showMA20 });
    }, [showMA20]);

    React.useEffect(() => {
      if (ma50Ref.current) ma50Ref.current.applyOptions({ visible: !!showMA50 });
    }, [showMA50]);

    React.useEffect(() => {
      const chart = chartRef.current;
      if (!chart || !rsiRef.current) return;
      if (showRSI) {
        chart.priceScale("right").applyOptions({ scaleMargins: { top: 0.08, bottom: 0.28 } });
        chart.priceScale("rsi").applyOptions({
          visible: true,
          scaleMargins: { top: 0.78, bottom: 0.02 },
        });
        rsiRef.current.applyOptions({ visible: true });
      } else {
        chart.priceScale("right").applyOptions({ scaleMargins: { top: 0.08, bottom: 0.08 } });
        chart.priceScale("rsi").applyOptions({ visible: false });
        rsiRef.current.applyOptions({ visible: false });
      }
    }, [showRSI]);

    // when symbol/timeframe changes, reset view data from stored bars
    React.useEffect(() => {
      const store = barsRef.current;
      const entry = store[symbol] && store[symbol][tf];
      if (seriesRef.current) {
        seriesRef.current.setData(entry && entry.bars ? entry.bars : []);
      }
      if (ma20Ref.current) ma20Ref.current.setData(entry && entry.bars ? calcMA(entry.bars, 20) : []);
      if (ma50Ref.current) ma50Ref.current.setData(entry && entry.bars ? calcMA(entry.bars, 50) : []);
      if (rsiRef.current) rsiRef.current.setData(entry && entry.bars ? calcRSI(entry.bars, 14) : []);
      setOhlcText("");
    }, [symbol, tf]);

    React.useEffect(() => {
      const p = prices && prices[symbol];
      if (!p || !seriesRef.current) return;
      const bucket = Math.floor(p.t / 1000 / tf) * tf;
      const time = bucket;

      const store = barsRef.current;
      if (!store[symbol]) store[symbol] = {};
      if (!store[symbol][tf]) store[symbol][tf] = { bars: [], cur: null };
      const entry = store[symbol][tf];

      if (!entry.cur || entry.cur.time !== time) {
        const o = p.mid;
        entry.cur = { time, open: o, high: o, low: o, close: o };
        entry.bars.push(entry.cur);
        if (entry.bars.length > 600) entry.bars.splice(0, entry.bars.length - 600);
      } else {
        entry.cur.high = Math.max(entry.cur.high, p.mid);
        entry.cur.low = Math.min(entry.cur.low, p.mid);
        entry.cur.close = p.mid;
      }

      seriesRef.current.update(entry.cur);
      if (showMA20 && ma20Ref.current) ma20Ref.current.setData(calcMA(entry.bars, 20));
      if (showMA50 && ma50Ref.current) ma50Ref.current.setData(calcMA(entry.bars, 50));
      if (showRSI && rsiRef.current) rsiRef.current.setData(calcRSI(entry.bars, 14));
      setOhlcText(
        "O " +
          fmtPrice(symbol, entry.cur.open) +
          "  H " +
          fmtPrice(symbol, entry.cur.high) +
          "  L " +
          fmtPrice(symbol, entry.cur.low) +
          "  C " +
          fmtPrice(symbol, entry.cur.close)
      );
    }, [prices, symbol, tf, showMA20, showMA50, showRSI]);

    // Draw position/order price lines for selected symbol
    React.useEffect(() => {
      const series = seriesRef.current;
      if (!series) return;

      for (const pl of priceLinesRef.current) {
        try {
          series.removePriceLine(pl);
        } catch {}
      }
      priceLinesRef.current = [];

      if (!demo) return;
      const symPositions = demo.positions.filter((p) => p.symbol === symbol);
      const symOrders = demo.pending.filter((o) => o.symbol === symbol);

      for (const pos of symPositions) {
        const sideClr = pos.side === "buy" ? "#089981" : "#f23645";
        const openLine = series.createPriceLine({
          price: pos.openPrice,
          color: sideClr,
          lineWidth: 1,
          lineStyle: LightweightCharts.LineStyle.Solid,
          axisLabelVisible: true,
          title:
            (pos.side === "buy" ? "BUY " : "SELL ") +
            pos.lots.toFixed(2) +
            " @ " +
            fmtPrice(symbol, pos.openPrice),
        });
        priceLinesRef.current.push(openLine);

        if (pos.sl != null) {
          const slLine = series.createPriceLine({
            price: pos.sl,
            color: "rgba(209,212,220,0.7)",
            lineWidth: 1,
            lineStyle: LightweightCharts.LineStyle.Dashed,
            axisLabelVisible: true,
            title: "SL " + fmtPrice(symbol, pos.sl),
          });
          priceLinesRef.current.push(slLine);
        }

        if (pos.tp != null) {
          const tpLine = series.createPriceLine({
            price: pos.tp,
            color: "rgba(209,212,220,0.7)",
            lineWidth: 1,
            lineStyle: LightweightCharts.LineStyle.Dashed,
            axisLabelVisible: true,
            title: "TP " + fmtPrice(symbol, pos.tp),
          });
          priceLinesRef.current.push(tpLine);
        }
      }

      for (const o of symOrders) {
        const line = series.createPriceLine({
          price: o.limitPrice,
          color: "rgba(59,130,246,0.9)",
          lineWidth: 1,
          lineStyle: LightweightCharts.LineStyle.Dotted,
          axisLabelVisible: true,
          title:
            "LMT " +
            (o.side === "buy" ? "BUY " : "SELL ") +
            o.lots.toFixed(2) +
            " @ " +
            fmtPrice(symbol, o.limitPrice),
        });
        priceLinesRef.current.push(line);
      }
    }, [demo, symbol]);

    function placeOrder(side) {
      const p = prices && prices[symbol];
      if (!p) return;
      const lotsN = clampNum(parseNum(lots) || 0, 0, 200);
      if (lotsN <= 0) return;

      const slN = parseNum(sl);
      const tpN = parseNum(tp);

      const limitN = parseNum(limit);
      const isLimit = limitN != null && limitN > 0;

      const openPrice = isLimit ? limitN : side === "buy" ? p.ask : p.bid;
      const stub = { symbol, side, lots: lotsN, openPrice };
      const marginReq = calcMarginRequired(stub, { ...p, mid: openPrice }, demo.leverage);
      const acct = computeAccount(demo, prices || {});
      if (acct.freeMargin < marginReq) {
        alert("Insufficient free margin.");
        return;
      }

      if (isLimit) {
        const order = {
          id: "ord_" + Math.random().toString(16).slice(2),
          symbol,
          side,
          lots: lotsN,
          limitPrice: limitN,
          createdAt: Date.now(),
          sl: slN,
          tp: tpN,
        };
        setDemo((cur) => ({ ...cur, pending: [order, ...cur.pending].slice(0, 200) }));
        return;
      }

      const pos = {
        id: "pos_" + Math.random().toString(16).slice(2),
        symbol,
        side,
        lots: lotsN,
        openPrice,
        openedAt: Date.now(),
        sl: slN,
        tp: tpN,
      };
      setDemo((cur) => ({ ...cur, positions: [pos, ...cur.positions].slice(0, 200) }));
    }

    const mid = prices && prices[symbol] ? fmtPrice(symbol, prices[symbol].mid) : "--";

    return e(
      "div",
      { className: "panel", style: { gridRow: "2 / 3", gridColumn: "2 / 3" } },
      e(
        "div",
        { className: "panelHeader" },
        e(
          "div",
          { className: "toolbar" },
          e("div", null, symbol),
          e("span", { className: "badge mono" }, mid)
        ),
        e(
          "div",
          { className: "toolbar" },
          e("span", { className: "mono muted", title: "OHLC" }, ohlcText || ""),
          e("button", { className: "toolbtn" + (tf === 60 ? " sel" : ""), onClick: () => setTf(60) }, "1m"),
          e("button", { className: "toolbtn" + (tf === 300 ? " sel" : ""), onClick: () => setTf(300) }, "5m"),
          e("button", { className: "toolbtn" + (tf === 3600 ? " sel" : ""), onClick: () => setTf(3600) }, "1h"),
          e("button", { className: "toolbtn" + (tf === 86400 ? " sel" : ""), onClick: () => setTf(86400) }, "1D"),
          e("button", { className: "toolbtn" + (showMA20 ? " sel" : ""), onClick: () => setShowMA20((v) => !v) }, "MA20"),
          e("button", { className: "toolbtn" + (showMA50 ? " sel" : ""), onClick: () => setShowMA50((v) => !v) }, "MA50"),
          e("button", { className: "toolbtn" + (showRSI ? " sel" : ""), onClick: () => setShowRSI((v) => !v) }, "RSI"),
          e(
            "button",
            {
              className: "toolbtn" + (transparent ? " sel" : ""),
              onClick: () => setTransparent((v) => !v),
              title: "Toggle chart background",
            },
            "BG"
          )
        )
      ),
      e(
        "div",
        { className: "chartBody" },
        e("div", { ref: elRef, style: { position: "absolute", inset: 0 } }),
        e(
          "div",
          { className: "overlay" },
          e(
            "div",
            { className: "overlayTitle" },
            e("div", null, "One-Click"),
            e("div", { className: "mono muted" }, limit && parseNum(limit) ? "LIMIT" : "MARKET")
          ),
          e(
            "div",
            { className: "overlayGrid" },
            e("div", { className: "muted" }, "Lots"),
            e("input", { className: "mono", value: lots, onChange: (ev) => setLots(ev.target.value), inputMode: "decimal" })
          ),
          e(
            "div",
            { className: "overlayGrid" },
            e("div", { className: "muted" }, "Limit"),
            e("input", { className: "mono", value: limit, onChange: (ev) => setLimit(ev.target.value), inputMode: "decimal" })
          ),
          e(
            "div",
            { className: "overlayGrid" },
            e("div", { className: "muted" }, "SL"),
            e("input", { className: "mono", value: sl, onChange: (ev) => setSl(ev.target.value), inputMode: "decimal" })
          ),
          e(
            "div",
            { className: "overlayGrid" },
            e("div", { className: "muted" }, "TP"),
            e("input", { className: "mono", value: tp, onChange: (ev) => setTp(ev.target.value), inputMode: "decimal" })
          ),
          e(
            "div",
            { className: "overlayGrid" },
            e("div", { className: "muted" }, "Lev"),
            e(
              "div",
              null,
              e("input", {
                className: "slider",
                type: "range",
                min: "1",
                max: "2000",
                value: String(demo.leverage),
                onChange: (ev) => {
                  const v = clampNum(parseNum(ev.target.value) || DEFAULT_LEVERAGE, 1, 2000);
                  setDemo((cur) => ({ ...cur, leverage: v }));
                },
              }),
              e("div", { className: "mono muted" }, "1:" + demo.leverage)
            )
          ),
          e(
            "div",
            { className: "overlayRow" },
            e("button", { className: "btn buy", onClick: () => placeOrder("buy") }, "BUY"),
            e("button", { className: "btn sell", onClick: () => placeOrder("sell") }, "SELL")
          )
        )
      )
    );
  }

  function TradePanel(props) {
    const { symbol, prices, demo, setDemo } = props;
    const p = prices && prices[symbol];
    const mid = p ? fmtPrice(symbol, p.mid) : "--";

    const [lots, setLots] = React.useState("0.10");
    const [limit, setLimit] = React.useState("");
    const [sl, setSl] = React.useState("");
    const [tp, setTp] = React.useState("");

    function placeOrder(side) {
      if (!p) return;
      const lotsN = clampNum(parseNum(lots) || 0, 0, 100);
      if (lotsN <= 0) return;

      const slN = parseNum(sl);
      const tpN = parseNum(tp);

      const limitN = parseNum(limit);
      const isLimit = limitN != null && limitN > 0;

      const openPrice = isLimit ? limitN : side === "buy" ? p.ask : p.bid;
      const stub = { symbol, side, lots: lotsN, openPrice };
      const marginReq = calcMarginRequired(
        stub,
        { ...p, mid: openPrice },
        demo.leverage
      );
      const acct = computeAccount(demo, prices || {});
      if (acct.freeMargin < marginReq) {
        alert("Insufficient free margin for this order.");
        return;
      }

      if (isLimit) {
        const order = {
          id: "ord_" + Math.random().toString(16).slice(2),
          symbol,
          side,
          lots: lotsN,
          limitPrice: limitN,
          createdAt: Date.now(),
          sl: slN,
          tp: tpN,
        };
        setDemo({ ...demo, pending: [order, ...demo.pending].slice(0, 100) });
        return;
      }

      const pos = {
        id: "pos_" + Math.random().toString(16).slice(2),
        symbol,
        side,
        lots: lotsN,
        openPrice,
        openedAt: Date.now(),
        sl: slN,
        tp: tpN,
      };
      setDemo({ ...demo, positions: [pos, ...demo.positions].slice(0, 100) });
    }

    return e(
      "div",
      { className: "panel", style: { gridRow: "2 / 3", gridColumn: "3 / 4" } },
      e(
        "div",
        { className: "panelHeader" },
        e("div", null, "Trade"),
        e("div", { className: "mono muted" }, mid)
      ),
      e(
        "div",
        { className: "form" },
        e(
          "div",
          { className: "row2" },
          e("div", { className: "muted" }, "Demo"),
          e("div", { className: "mono" }, "$" + fmtMoney(demo.balance) + " (1:" + demo.leverage + ")")
        ),
        e(
          "div",
          { className: "row2" },
          e("div", { className: "muted" }, "Mode"),
          e("div", { className: "mono muted" }, limit && parseNum(limit) ? "Limit Order" : "Instant Execution")
        ),
        e(
          "div",
          { className: "row2" },
          e("div", { className: "muted" }, "Symbol"),
          e("div", { className: "mono" }, symbol)
        ),
        e(
          "div",
          { className: "row2" },
          e("div", { className: "muted" }, "Lots"),
          e("input", {
            className: "mono",
            value: lots,
            onChange: (ev) => setLots(ev.target.value),
            inputMode: "decimal",
          })
        ),
        e(
          "div",
          { className: "row2" },
          e("div", { className: "muted" }, "Limit"),
          e("input", {
            className: "mono",
            value: limit,
            onChange: (ev) => setLimit(ev.target.value),
            placeholder: mid === "--" ? "" : mid,
            inputMode: "decimal",
          })
        ),
        e(
          "div",
          { className: "row2" },
          e("div", { className: "muted" }, "Stop Loss"),
          e("input", {
            className: "mono",
            value: sl,
            onChange: (ev) => setSl(ev.target.value),
            inputMode: "decimal",
          })
        ),
        e(
          "div",
          { className: "row2" },
          e("div", { className: "muted" }, "Take Profit"),
          e("input", {
            className: "mono",
            value: tp,
            onChange: (ev) => setTp(ev.target.value),
            inputMode: "decimal",
          })
        ),
        e(
          "div",
          { className: "actions" },
          e("button", { className: "btn buy", onClick: () => placeOrder("buy") }, "BUY"),
          e("button", { className: "btn sell", onClick: () => placeOrder("sell") }, "SELL")
        ),
        e(
          "div",
          { className: "muted", style: { paddingTop: 6 } },
          e("span", { className: "mono" }, "UI throttle: 5Hz"),
          " • Market/Limit + SL/TP demo"
        )
      )
    );
  }

  function HistoryPanel(props) {
    const { demo, prices, setDemo } = props;
    const acct = computeAccount(demo, prices || {});
    const [tab, setTab] = React.useState("positions");

    function closePos(id) {
      const pos = demo.positions.find((p) => p.id === id);
      if (!pos) return;
      const px = prices && prices[pos.symbol];
      if (!px) return;
      const closePrice = pos.side === "buy" ? px.bid : px.ask;
      const qty = pos.lots * CONTRACT_SIZE[pos.symbol];
      const pnl = (closePrice - pos.openPrice) * qty * sideSign(pos.side);
      const trade = { ...pos, closePrice, closeReason: "MANUAL", pnl, closedAt: Date.now() };
      setDemo({
        ...demo,
        balance: demo.balance + pnl,
        positions: demo.positions.filter((p) => p.id !== id),
        history: [trade, ...demo.history].slice(0, 200),
      });
    }

    function cancelOrder(id) {
      setDemo({ ...demo, pending: demo.pending.filter((o) => o.id !== id) });
    }

    function closeAll() {
      if (!demo.positions.length) return;
      if (!confirm("Close all positions?")) return;
      const px = prices || {};
      let balance = demo.balance;
      const closed = [];
      for (const pos of demo.positions) {
        const p = px[pos.symbol];
        if (!p) continue;
        const closePrice = pos.side === "buy" ? p.bid : p.ask;
        const qty = pos.lots * CONTRACT_SIZE[pos.symbol];
        const pnl = (closePrice - pos.openPrice) * qty * sideSign(pos.side);
        balance += pnl;
        closed.push({ ...pos, closePrice, closeReason: "MANUAL", pnl, closedAt: Date.now() });
      }
      setDemo({
        ...demo,
        balance,
        positions: [],
        history: [...closed, ...demo.history].slice(0, 200),
      });
    }

    return e(
      "div",
      { className: "panel", style: { gridRow: "3 / 4", gridColumn: "2 / 3" } },
      e(
        "div",
        { className: "panelHeader" },
        e(
          "div",
          { className: "tabs" },
          e(
            "button",
            { className: "tab" + (tab === "positions" ? " sel" : ""), onClick: () => setTab("positions") },
            "Open Positions"
          ),
          e(
            "button",
            { className: "tab" + (tab === "orders" ? " sel" : ""), onClick: () => setTab("orders") },
            "Pending Orders"
          ),
          e(
            "button",
            { className: "tab" + (tab === "history" ? " sel" : ""), onClick: () => setTab("history") },
            "History"
          )
        ),
        e(
          "div",
          { className: "toolbar" },
          e("span", { className: "kv mono" }, e("span", { className: "k" }, "Bal"), e("span", { className: "v" }, "$" + fmtMoney(acct.balance))),
          e("span", { className: "kv mono" }, e("span", { className: "k" }, "Eq"), e("span", { className: "v " + (acct.unrealized >= 0 ? "pos" : "neg") }, "$" + fmtMoney(acct.equity))),
          e("span", { className: "kv mono" }, e("span", { className: "k" }, "Free"), e("span", { className: "v" }, "$" + fmtMoney(acct.freeMargin))),
          e("span", { className: "kv mono" }, e("span", { className: "k" }, "ML"), e("span", { className: "v" }, acct.marginLevel === Infinity ? "∞" : acct.marginLevel.toFixed(0) + "%")),
          tab === "positions"
            ? e("button", { className: "smallbtn", onClick: closeAll, title: "Close all open positions" }, "Close All")
            : null
        )
      ),
      tab === "positions"
        ? e(
            "div",
            null,
            e(
              "div",
              { className: "tableHead mono" },
              e("div", null, "ID"),
              e("div", null, "Symbol"),
              e("div", { className: "right" }, "Side"),
              e("div", { className: "right" }, "Lots"),
              e("div", { className: "right" }, "Open"),
              e("div", { className: "right" }, "P/L"),
              e("div", { className: "right" }, "Action")
            ),
            demo.positions.length
              ? demo.positions.map((pos) => {
                  const px = prices && prices[pos.symbol];
                  const pnl = px ? calcPositionUnrealized(pos, px) : 0;
                  return e(
                    "div",
                    { key: pos.id, className: "tableRow mono" },
                    e("div", null, pos.id.slice(-6)),
                    e("div", null, pos.symbol),
                    e("div", { className: "right " + (pos.side === "buy" ? "up" : "down") }, pos.side.toUpperCase()),
                    e("div", { className: "right" }, pos.lots.toFixed(2)),
                    e("div", { className: "right" }, fmtPrice(pos.symbol, pos.openPrice)),
                    e("div", { className: "right " + (pnl >= 0 ? "up" : "down") }, fmtMoney(pnl)),
                    e("div", { className: "right" }, e("button", { className: "smallbtn", onClick: () => closePos(pos.id) }, "Close"))
                  );
                })
              : e("div", { className: "muted", style: { padding: 8 } }, "No open positions.")
          )
        : tab === "orders"
          ? e(
              "div",
              null,
              e(
                "div",
                { className: "tableHead mono" },
                e("div", null, "ID"),
                e("div", null, "Symbol"),
                e("div", { className: "right" }, "Side"),
                e("div", { className: "right" }, "Lots"),
                e("div", { className: "right" }, "Limit"),
                e("div", { className: "right" }, "SL/TP"),
                e("div", { className: "right" }, "Action")
              ),
              demo.pending.length
                ? demo.pending.map((o) =>
                    e(
                      "div",
                      { key: o.id, className: "tableRow mono" },
                      e("div", null, o.id.slice(-6)),
                      e("div", null, o.symbol),
                      e("div", { className: "right " + (o.side === "buy" ? "up" : "down") }, o.side.toUpperCase()),
                      e("div", { className: "right" }, o.lots.toFixed(2)),
                      e("div", { className: "right" }, fmtPrice(o.symbol, o.limitPrice)),
                      e("div", { className: "right muted" }, (o.sl != null ? "SL " + fmtPrice(o.symbol, o.sl) : "--") + " / " + (o.tp != null ? "TP " + fmtPrice(o.symbol, o.tp) : "--")),
                      e("div", { className: "right" }, e("button", { className: "smallbtn", onClick: () => cancelOrder(o.id) }, "Cancel"))
                    )
                  )
                : e("div", { className: "muted", style: { padding: 8 } }, "No pending orders.")
            )
          : e(
              "div",
              null,
              e(
                "div",
                { className: "tableHead mono" },
                e("div", null, "Time"),
                e("div", null, "Symbol"),
                e("div", { className: "right" }, "Side"),
                e("div", { className: "right" }, "Lots"),
                e("div", { className: "right" }, "Close"),
                e("div", { className: "right" }, "P/L"),
                e("div", { className: "right" }, "Reason")
              ),
              demo.history.length
                ? demo.history.slice(0, 200).map((t) =>
                    e(
                      "div",
                      { key: t.closedAt + ':' + t.id, className: "tableRow mono" },
                      e("div", null, new Date(t.closedAt).toLocaleTimeString()),
                      e("div", null, t.symbol),
                      e("div", { className: "right " + (t.side === "buy" ? "up" : "down") }, t.side.toUpperCase()),
                      e("div", { className: "right" }, t.lots.toFixed(2)),
                      e("div", { className: "right" }, fmtPrice(t.symbol, t.closePrice)),
                      e("div", { className: "right " + (t.pnl >= 0 ? "up" : "down") }, fmtMoney(t.pnl)),
                      e("div", { className: "right muted" }, t.closeReason)
                    )
                  )
                : e("div", { className: "muted", style: { padding: 8 } }, "No history.")
            )
    );
  }

  function App() {
    const { connected, prices } = useThrottledPrices(100);
    const [selected, setSelected] = React.useState("XAUUSD");
    const { demo, setDemo } = useDemoAccount(prices);
    const acct = computeAccount(demo, prices || {});

    return e(
      "div",
      { className: "frame" },
      e(
        "div",
        { className: "grid" },
        e(
          "div",
          { className: "panel titlebar" },
          e(
            "div",
            { className: "left" },
            e("div", { style: { fontWeight: 900, letterSpacing: "0.06em" } }, "TERMINAL"),
            e("div", { className: "muted mono" }, "XAUUSD / FX / Crypto")
          ),
          e(
            "div",
            { className: "toolbar" },
            e("div", { className: "mono " + (connected ? "connected" : "disconnected") }, connected ? "LIVE" : "OFFLINE"),
            e("span", { className: "pill mono" }, "Balance $" + fmtMoney(acct.balance)),
            e("span", { className: "pill mono" }, "Equity $" + fmtMoney(acct.equity)),
            e("span", { className: "pill mono" }, "ML " + (acct.marginLevel === Infinity ? "∞" : acct.marginLevel.toFixed(0) + "%")),
            e("span", { className: "pill mono" }, "1:" + demo.leverage),
            e(
              "select",
              { className: "toolbtn mono", value: "demo", onChange: () => {}, title: "Switch Account" },
              e("option", { value: "demo" }, "Demo")
            )
          )
        ),
        e(MarketWatch, { prices, selected, onSelect: setSelected }),
        e(ChartPanel, { symbol: selected, prices, demo, setDemo }),
        e(HistoryPanel, { demo, prices, setDemo })
      )
    );
  }

  ReactDOM.createRoot(document.getElementById("root")).render(e(App));
})();
