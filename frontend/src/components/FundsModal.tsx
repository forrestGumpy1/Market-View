import { useState } from "react";
import { cx, fmt2, fmtMoney } from "../utils/terminalFormat";

export type FundsTx = {
  id: string;
  time: number;
  kind: "DEPOSIT" | "WITHDRAW";
  amount: number;
  status: "DONE";
};

export default function FundsModal(props: {
  open: boolean;
  onClose: () => void;
  onDeposit: (amount: number) => void;
  onWithdraw: (amount: number) => void;
  txs: FundsTx[];
}) {
  const { open, onClose, onDeposit, onWithdraw, txs } = props;
  const [amount, setAmount] = useState("500");
  if (!open) return null;

  const amt = Number.parseFloat(amount);
  const safeAmt = Number.isFinite(amt) ? fmt2(Math.max(0, amt)) : 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[rgba(0,0,0,0.6)] p-4">
      <div className="w-full max-w-[720px] border border-[#1e222d] bg-[#111418]">
        <div className="flex h-10 items-center justify-between border-b border-[#1e222d] px-3 text-[12px]">
          <div className="font-medium tracking-wide">Funds</div>
          <button className="font-mono text-[#8b949e] hover:text-[#d1d4dc]" onClick={onClose}>
            ESC
          </button>
        </div>

        <div className="grid grid-cols-[1fr_1fr] gap-3 p-3">
          <div className="border border-[#1e222d] bg-[#050505] p-3">
            <div className="text-[11px] text-[#8b949e]">Amount (USD)</div>
            <input
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              inputMode="decimal"
              className="mt-2 h-9 w-full border border-[#1e222d] bg-[#111418] px-2 font-mono text-[12px] text-[#d1d4dc] outline-none focus:border-[#2a2f37]"
            />
            <div className="mt-3 grid grid-cols-2 gap-2">
              <button
                className="h-9 bg-[#089981] px-2 text-[12px] font-medium text-[#050505] hover:brightness-110"
                onClick={() => onDeposit(safeAmt)}
              >
                Deposit
              </button>
              <button
                className="h-9 bg-[#f23645] px-2 text-[12px] font-medium text-[#050505] hover:brightness-110"
                onClick={() => onWithdraw(safeAmt)}
              >
                Withdraw
              </button>
            </div>
          </div>

          <div className="border border-[#1e222d] bg-[#050505] p-3">
            <div className="mb-2 text-[11px] text-[#8b949e]">Transaction History</div>
            <div className="max-h-[220px] overflow-auto">
              {txs.length === 0 ? (
                <div className="text-[12px] text-[#8b949e]">No transactions.</div>
              ) : (
                <div className="grid grid-cols-[120px_1fr_1fr_72px] gap-x-2 text-[11px] text-[#8b949e]">
                  <div>Time</div>
                  <div>Type</div>
                  <div className="text-right">Amount</div>
                  <div className="text-right">Status</div>
                  {txs
                    .slice()
                    .reverse()
                    .map((t) => (
                      <div key={t.id} className="contents">
                        <div className="font-mono text-[#8b949e]">{new Date(t.time).toLocaleTimeString()}</div>
                        <div className="font-mono text-[#d1d4dc]">{t.kind}</div>
                        <div
                          className={cx(
                            "text-right font-mono",
                            t.kind === "DEPOSIT" ? "text-[#089981]" : "text-[#f23645]"
                          )}
                        >
                          {t.kind === "DEPOSIT" ? "+" : "-"}${fmtMoney(t.amount)}
                        </div>
                        <div className="text-right font-mono text-[#8b949e]">{t.status}</div>
                      </div>
                    ))}
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="border-t border-[#1e222d] px-3 py-2 text-[11px] text-[#8b949e]">
          Demo wallet only (no backend persistence).
        </div>
      </div>
    </div>
  );
}

