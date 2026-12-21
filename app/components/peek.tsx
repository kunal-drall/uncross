"use client";

import { Connection } from "@solana/web3.js";
import { useState } from "react";
import { bookPda, TEE_URL } from "@/lib/uncross/constants.ts";
import { trader, useTrader } from "@/lib/trader.ts";

type Row = { ask: string; got: string; blocked: boolean | null; ms: number };

/** Runs real requests against the rollup, as a stranger and as the owner, and shows what came back. */
export function Peek({ market }: { market: number }) {
  const { stage, lastOrder } = useTrader();
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    setRows([]);
    const stranger = new Connection(TEE_URL, "processed");
    const add = async (ask: string, probe: () => Promise<[string, boolean | null]>) => {
      const started = performance.now();
      const [got, blocked] = await probe().catch((e): [string, boolean | null] => [`No answer: ${e.message}`, null]);
      setRows((r) => [...r, { ask, got, blocked, ms: Math.round(performance.now() - started) }]);
    };
    const size = (a: { data: Uint8Array } | null): [string, boolean] =>
      a ? [`${a.data.length} bytes`, false] : ["null", true];

    await add("A stranger reads the order book", async () => size(await stranger.getAccountInfo(bookPda(market))));
    const seat = trader.seatAddress;
    if (stage === "ready" && seat && trader.connection) {
      const mine = trader.connection;
      await add("You read the order book", async () => size(await mine.getAccountInfo(bookPda(market))));
      if (lastOrder) {
        await add("A stranger opens your last order's transaction", async () => {
          const tx = await stranger.getTransaction(lastOrder, {
            maxSupportedTransactionVersion: 0,
            commitment: "confirmed",
          });
          if (!tx) return ["null", true];
          const { message } = tx.transaction as unknown as { message: { accountKeys: unknown[]; instructions: unknown[] } };
          const [keys, ixs] = [message.accountKeys.length, message.instructions.length];
          return [`${keys} accounts, ${ixs} instructions`, keys === 0 && ixs === 0];
        });
      }
      await add("A stranger reads your seat", async () => size(await stranger.getAccountInfo(seat)));
      await add("You read your seat", async () => size(await mine.getAccountInfo(seat)));
    }
    setBusy(false);
  };

  return (
    <div className="peek">
      <p>
        The book sits in an Intel TDX enclave with nobody on its access list. Don&apos;t take our word for it. These are
        live requests from your browser.
      </p>
      <button type="button" className="quiet" onClick={run} disabled={busy}>
        {busy ? "Asking…" : rows.length ? "Try again" : "Try to read the book"}
      </button>
      {rows.length > 0 && (
        <ul>
          {rows.map((r) => (
            <li key={r.ask} data-blocked={r.blocked === null ? "unknown" : r.blocked}>
              <span>{r.ask}</span>
              <code>{r.got}</code>
              <small>{r.ms} ms</small>
            </li>
          ))}
        </ul>
      )}
      {rows.length > 0 && stage !== "ready" && (
        <p className="small">Take a seat and place an order to test your own order as well.</p>
      )}
    </div>
  );
}
