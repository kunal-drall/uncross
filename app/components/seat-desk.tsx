"use client";

import { useEffect, useState } from "react";
import { usd } from "@/lib/format.ts";
import { trader, useTrader } from "@/lib/trader.ts";
import { explain } from "@/lib/uncross/constants.ts";
import { findWallets, type WalletOption } from "@/lib/wallet.ts";

const STEPS = [
  { stage: "opening", label: "Taking a seat on Solana devnet" },
  { stage: "sealing", label: "Sealing it inside the enclave" },
] as const;

/** What stands where the order ticket goes, until there is a seat to trade from. */
export function SeatDesk() {
  const { stage, seat, error } = useTrader();
  const [wallets, setWallets] = useState<WalletOption[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => findWallets(setWallets), []);

  const withWallet = async (option: WalletOption) => {
    setProblem(null);
    try {
      await trader.open(await option.connect());
    } catch (e) {
      setProblem(explain(e));
    }
  };

  if (stage === "restoring") {
    return (
      <div className="ticket desk">
        <h2>Finding your seat…</h2>
      </div>
    );
  }

  if (stage === "opening" || stage === "sealing") {
    const at = STEPS.findIndex((s) => s.stage === stage);
    return (
      <div className="ticket desk" role="status">
        <h2>Opening your seat</h2>
        <ol className="steps">
          {STEPS.map((s, i) => (
            <li key={s.stage} data-state={i < at ? "done" : i === at ? "now" : "next"}>
              {s.label}
            </li>
          ))}
        </ol>
        <p>This takes a few seconds. We pay the network fees.</p>
      </div>
    );
  }

  if (stage === "leaving") {
    return (
      <div className="ticket desk" role="status">
        <h2>Cashing out</h2>
        <p>Your seat is moving back to Solana, and its balance to your own token account.</p>
      </div>
    );
  }

  const back = stage === "left" && seat;
  const owed = back && seat.balance > 0;
  return (
    <div className="ticket desk">
      <h2>{owed ? "Your seat is back on Solana" : back ? "You've cashed out" : "Take a seat"}</h2>
      <p>
        {back
          ? seat.balance > 0
            ? `It holds ${usd(seat.balance)}. Take it to the table, or move it to your own token account.`
            : "Your balance is in your own token account on Solana devnet. Your seat is still yours."
          : "You get 1,000 test dollars. There's nothing to install, and we pay the network fees."}
      </p>
      <button type="button" className="primary" onClick={() => void trader.open()}>
        {back ? "Come back to the table" : "Start trading"}
      </button>
      {owed && (
        <button type="button" className="quiet" onClick={() => void trader.withdraw()}>
          Move it to my account
        </button>
      )}
      {!back && wallets.length > 0 && (
        <div className="wallets">
          <p>Or keep the seat in your own wallet:</p>
          {wallets.map((w) => (
            <button type="button" className="quiet" key={w.name} onClick={() => void withWallet(w)}>
              <img src={w.icon} alt="" width={18} height={18} /> {w.name}
            </button>
          ))}
        </div>
      )}
      {(error || problem) && (
        <p className="error" role="alert">
          {problem ?? error}
        </p>
      )}
      <p className="small">Test money on Solana devnet. It has no value.</p>
    </div>
  );
}
