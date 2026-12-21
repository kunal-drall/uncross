"use client";

import { useEffect, useState } from "react";
import { hex } from "@/lib/format.ts";
import { liveMarket, useMarket } from "@/lib/live.ts";
import { MARKETS } from "@/lib/markets.ts";
import type { Clear, Market } from "@/lib/uncross/accounts.ts";
import { bellDelay } from "@/lib/uncross/round.ts";

type Checked = Clear & { seed: Uint8Array; delay: number; ok: boolean };

async function check(market: Market): Promise<Checked[]> {
  const rounds = new Map(market.history.map((r) => [r.round, r]));
  const done = market.tape.filter((c) => rounds.has(c.round));
  return Promise.all(
    done.map(async (c) => {
      const { seed } = rounds.get(c.round)!;
      const delay = await bellDelay(seed, c.round, c.batch, market.params);
      return { ...c, seed, delay, ok: c.openSlot + delay === c.bellSlot };
    }),
  );
}

/** Recomputes every recent bell from the seed published after its round. Runs in the browser. */
export function VerifyBells() {
  const [id, setId] = useState(0);
  const market = useMarket(liveMarket(id));
  const [bells, setBells] = useState<Checked[] | null>(null);
  const [all, setAll] = useState(false);

  const finished = market?.history[0]?.round;
  useEffect(() => {
    let current = true;
    setBells(null);
    if (market) void check(market).then((b) => current && setBells(b));
    return () => void (current = false);
    // Only a finished round reveals a new seed.
  }, [id, finished, market === null]);

  const good = bells?.filter((b) => b.ok).length ?? 0;
  return (
    <div className="verify">
      <nav className="markets" aria-label="Market to check">
        {MARKETS.map((m) => (
          <button key={m.id} type="button" aria-pressed={m.id === id} onClick={() => setId(m.id)}>
            {m.name}
          </button>
        ))}
      </nav>
      <p className="verify-sum" role="status" data-ok={bells ? good === bells.length : undefined}>
        {!bells ? "Reading the market…" : `${good} of ${bells.length} bells match their seed`}
      </p>
      {bells && bells.length > 0 && (
        <>
          <div className="scroll">
            <table className="tape verify-table">
              <thead>
                <tr>
                  <th scope="col">Round and batch</th>
                  <th scope="col">Seed</th>
                  <th scope="col">Batch opened at slot</th>
                  <th scope="col">Seed says wait</th>
                  <th scope="col">Bell due at slot</th>
                  <th scope="col">Rang at slot</th>
                  <th scope="col">Match</th>
                </tr>
              </thead>
              <tbody>
                {bells.slice(0, all ? undefined : 10).map((b) => (
                  <tr key={b.serial} data-traded="true">
                    <td>
                      {b.round}, batch {b.batch}
                    </td>
                    <td title={hex(b.seed)}>{hex(b.seed).slice(0, 10)}…</td>
                    <td>{b.openSlot}</td>
                    <td>{b.delay}</td>
                    <td>{b.openSlot + b.delay}</td>
                    <td>{b.atLock ? "Round closed first" : b.clearSlot}</td>
                    <td>{b.ok ? "Yes" : "No"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {bells.length > 10 && !all && (
            <button type="button" className="quiet" onClick={() => setAll(true)}>
              Show all {bells.length}
            </button>
          )}
        </>
      )}
    </div>
  );
}

type Attestation = { ok: boolean; checkedAt: number; status?: string; measurement?: string; reason?: string };

export function Attest() {
  const [answer, setAnswer] = useState<Attestation | null>(null);
  const [busy, setBusy] = useState(false);
  const ask = async () => {
    setBusy(true);
    const failed = { ok: false, checkedAt: Date.now() };
    setAnswer(await fetch("/api/attest").then((r) => r.json() as Promise<Attestation>).catch(() => failed));
    setBusy(false);
  };
  return (
    <div className="verify">
      <button type="button" className="quiet" onClick={ask} disabled={busy}>
        {busy ? "Checking the quote…" : answer ? "Check again" : "Check the enclave"}
      </button>
      <div role="status">
        {answer && (
          <p className="verify-sum" data-ok={answer.ok}>
            {answer.ok ? "Genuine Intel TDX hardware" : "The check didn't pass or didn't finish. Try again in a minute."}
          </p>
        )}
        {answer?.reason && <p className="small">{answer.reason}</p>}
        {answer?.ok && (
          <dl className="sums attest">
            <div>
              <dt>Checked at</dt>
              <dd>{new Date(answer.checkedAt).toLocaleTimeString([], { hour12: false })}</dd>
            </div>
            <div>
              <dt>Intel&apos;s verdict on its firmware</dt>
              <dd>{answer.status?.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()}</dd>
            </div>
            <div>
              <dt>Measurement of the enclave</dt>
              <dd title={answer.measurement}>{answer.measurement?.slice(0, 16)}…</dd>
            </div>
          </dl>
        )}
      </div>
    </div>
  );
}
