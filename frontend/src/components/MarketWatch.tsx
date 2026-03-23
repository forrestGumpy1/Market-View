import { memo, useEffect, useRef, useState } from "react";
import type { SymbolCode } from "../utils/MarginEngine";
import type { Dir, PriceViewWithDir } from "../hooks/useThrottledPriceStream";
import { cx, fmtPrice, fmtSpread } from "../utils/terminalFormat";

const MarketRow = memo(function MarketRow(props: {
  symbol: SymbolCode;
  selected: boolean;
  onSelect: (s: SymbolCode) => void;
  price?: PriceViewWithDir;
}) {
  const { symbol, selected, onSelect, price } = props;
  const [flash, setFlash] = useState<Dir>("flat");
  const lastMidRef = useRef<number | null>(null);

  useEffect(() => {
    if (!price) return;
    const prev = lastMidRef.current;
    lastMidRef.current = price.mid;
    if (prev == null) return;
    const dir: Dir = price.mid > prev ? "up" : price.mid < prev ? "down" : "flat";
    if (dir === "flat") return;
    setFlash(dir);
    const t = window.setTimeout(() => setFlash("flat"), 150);
    return () => window.clearTimeout(t);
  }, [price?.mid]);

  const flashBg =
    flash === "up"
      ? "bg-[rgba(8,153,129,0.18)]"
      : flash === "down"
        ? "bg-[rgba(242,54,69,0.18)]"
        : "";

  return (
    <button
      type="button"
      onClick={() => onSelect(symbol)}
      className={cx(
        "grid w-full grid-cols-[86px_1fr_1fr_64px] items-center gap-2 border-b border-[#1e222d] px-2 py-1 text-left text-[12px] hover:bg-[#0b0b0b]",
        selected && "bg-[#0b0b0b]",
        flashBg
      )}
    >
      <div className="font-mono text-[#d1d4dc]">{symbol}</div>
      <div
        className={cx(
          "font-mono tabular-nums",
          price?.dir === "up" && "text-[#089981]",
          price?.dir === "down" && "text-[#f23645]"
        )}
      >
        {price ? fmtPrice(symbol, price.bid) : "--"}
      </div>
      <div
        className={cx(
          "font-mono tabular-nums",
          price?.dir === "up" && "text-[#089981]",
          price?.dir === "down" && "text-[#f23645]"
        )}
      >
        {price ? fmtPrice(symbol, price.ask) : "--"}
      </div>
      <div className="font-mono tabular-nums text-right text-[#8b949e]">
        {price ? fmtSpread(symbol, price.bid, price.ask) : "--"}
      </div>
    </button>
  );
});

export default function MarketWatch(props: {
  symbols: readonly SymbolCode[];
  selected: SymbolCode;
  onSelect: (s: SymbolCode) => void;
  prices: Partial<Record<SymbolCode, PriceViewWithDir>>;
}) {
  const { symbols, selected, onSelect, prices } = props;

  return (
    <div className="h-full border border-[#1e222d] bg-[#111418]">
      <div className="flex h-8 items-center justify-between border-b border-[#1e222d] px-2 text-[12px]">
        <div className="font-medium tracking-wide">Market Watch</div>
        <div className="font-mono text-[#8b949e]">Spread</div>
      </div>
      <div className="grid grid-cols-[86px_1fr_1fr_64px] gap-2 border-b border-[#1e222d] px-2 py-1 text-[11px] text-[#8b949e]">
        <div>Symbol</div>
        <div>Bid</div>
        <div>Ask</div>
        <div className="text-right">Live</div>
      </div>
      <div className="h-[calc(100%-64px)] overflow-auto">
        {symbols.map((s) => (
          <MarketRow
            key={s}
            symbol={s}
            selected={s === selected}
            onSelect={onSelect}
            price={prices[s]}
          />
        ))}
      </div>
    </div>
  );
}

