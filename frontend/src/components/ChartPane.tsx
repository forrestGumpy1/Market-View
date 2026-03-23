import { useEffect, useRef } from "react";
import {
  ColorType,
  LineStyle,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
  type CandlestickData,
} from "lightweight-charts";
import type { SymbolCode } from "../utils/MarginEngine";
import type { PriceViewWithDir } from "../hooks/useThrottledPriceStream";
import type { BarsStore, Tf } from "../utils/bars";
import { calcMA, calcRSI } from "../utils/indicators";
import { fmtPrice } from "../utils/terminalFormat";

export default function ChartPane(props: {
  symbol: SymbolCode;
  tf: Tf;
  barsStoreRef: React.MutableRefObject<BarsStore>;
  prices: Partial<Record<SymbolCode, PriceViewWithDir>>;
  showMA20: boolean;
  showMA50: boolean;
  showRSI: boolean;
  transparent: boolean;
}) {
  const { symbol, tf, barsStoreRef, prices, showMA20, showMA50, showRSI, transparent } = props;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const ma20Ref = useRef<ISeriesApi<"Line"> | null>(null);
  const ma50Ref = useRef<ISeriesApi<"Line"> | null>(null);
  const rsiRef = useRef<ISeriesApi<"Line"> | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const chart = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: transparent ? "rgba(0,0,0,0)" : "#050505" },
        textColor: "#d1d4dc",
        fontSize: 12,
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'JetBrains Mono', monospace",
      },
      grid: { vertLines: { color: "#1e222d" }, horzLines: { color: "#1e222d" } },
      rightPriceScale: { borderColor: "#1e222d" },
      timeScale: { borderColor: "#1e222d", timeVisible: true, secondsVisible: false },
      crosshair: {
        vertLine: { color: "#2a2f37", width: 1, style: LineStyle.Solid },
        horzLine: { color: "#2a2f37", width: 1, style: LineStyle.Solid },
      },
      handleScale: false,
      handleScroll: true,
    });

    const candles = chart.addCandlestickSeries({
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
    const ma20 = chart.addLineSeries({ color: "rgba(209,212,220,0.85)", lineWidth: 1 });
    const ma50 = chart.addLineSeries({ color: "rgba(59,130,246,0.9)", lineWidth: 1 });
    const rsi = chart.addLineSeries({ color: "rgba(209,212,220,0.8)", lineWidth: 1, priceScaleId: "rsi" });

    chart.priceScale("right").applyOptions({ scaleMargins: { top: 0.08, bottom: showRSI ? 0.28 : 0.08 } });
    chart.priceScale("rsi").applyOptions({
      visible: showRSI,
      scaleMargins: { top: 0.78, bottom: 0.02 },
      borderColor: "#1e222d",
    });
    rsi.priceScale().applyOptions({ autoScale: false, visible: true });

    chartRef.current = chart;
    candleRef.current = candles;
    ma20Ref.current = ma20;
    ma50Ref.current = ma50;
    rsiRef.current = rsi;

    // Optional chart API for debugging
    (window as any).__chartApi = chart;
    (window as any).__series = candles;

    return () => {
      try {
        chart.remove();
      } catch {}
      chartRef.current = null;
      candleRef.current = null;
      ma20Ref.current = null;
      ma50Ref.current = null;
      rsiRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.applyOptions({
      layout: { background: { type: ColorType.Solid, color: transparent ? "rgba(0,0,0,0)" : "#050505" } },
    });
  }, [transparent]);

  useEffect(() => {
    ma20Ref.current?.applyOptions({ visible: showMA20 });
  }, [showMA20]);
  useEffect(() => {
    ma50Ref.current?.applyOptions({ visible: showMA50 });
  }, [showMA50]);
  useEffect(() => {
    const chart = chartRef.current;
    const rsi = rsiRef.current;
    if (!chart || !rsi) return;
    if (showRSI) {
      chart.priceScale("right").applyOptions({ scaleMargins: { top: 0.08, bottom: 0.28 } });
      chart.priceScale("rsi").applyOptions({ visible: true, scaleMargins: { top: 0.78, bottom: 0.02 } });
      rsi.applyOptions({ visible: true });
    } else {
      chart.priceScale("right").applyOptions({ scaleMargins: { top: 0.08, bottom: 0.08 } });
      chart.priceScale("rsi").applyOptions({ visible: false });
      rsi.applyOptions({ visible: false });
    }
  }, [showRSI]);

  useEffect(() => {
    const entry = barsStoreRef.current[symbol]?.[tf];
    const bars = entry?.bars || [];
    candleRef.current?.setData(bars);
    ma20Ref.current?.setData(calcMA(bars, 20));
    ma50Ref.current?.setData(calcMA(bars, 50));
    rsiRef.current?.setData(calcRSI(bars, 14));
  }, [barsStoreRef, symbol, tf]);

  useEffect(() => {
    const entry = barsStoreRef.current[symbol]?.[tf];
    if (!entry?.cur) return;
    candleRef.current?.update(entry.cur);

    // Update indicator endpoints (cheap)
    const bars = entry.bars;
    if (showMA20) {
      const ma = calcMA(bars, 20);
      const last = ma[ma.length - 1];
      if (last) ma20Ref.current?.update(last);
    }
    if (showMA50) {
      const ma = calcMA(bars, 50);
      const last = ma[ma.length - 1];
      if (last) ma50Ref.current?.update(last);
    }
    if (showRSI) {
      const rsi = calcRSI(bars, 14);
      const last = rsi[rsi.length - 1];
      if (last) rsiRef.current?.update(last);
    }
  }, [prices, symbol, tf, barsStoreRef, showMA20, showMA50, showRSI]);

  const topPrice = prices[symbol];

  return (
    <div className="relative h-full border border-[#1e222d] bg-[#111418]">
      <div className="flex h-8 items-center justify-between border-b border-[#1e222d] px-2 text-[12px]">
        <div className="font-medium tracking-wide">{symbol}</div>
        <div className="font-mono tabular-nums text-[#8b949e]">
          {topPrice ? `${fmtPrice(symbol, topPrice.bid)} / ${fmtPrice(symbol, topPrice.ask)}` : "-- / --"}
        </div>
      </div>
      <div ref={containerRef} className="h-[calc(100%-32px)] w-full bg-[#050505]" />
    </div>
  );
}

