"use client";

import { useEffect, useMemo, useState } from "react";
import { type Prices, type Recording, type Run, simulate, unpack } from "@/lib/sim.ts";

const W = 1_000;
const RUNS = 20;
/** The live SOL market's volatility floor. */
const VARIANCE = 4_800_000_000;
const LEADS = [50, 100, 150, 200, 300, 400, 600, 800];
const dollars = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

/** The same recorded prices and the same sniper, in an open book and in sealed batches. */
export function Snipers() {
  const [data, setData] = useState<{ prices: Prices; recorded: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const [at, setAt] = useState(1);
  const lead = LEADS[at];

  useEffect(() => {
    fetch("/sol-ticks.json")
      .then((r) => r.json() as Promise<Recording>)
      .then((r) => setData({ prices: unpack(r), recorded: r.recorded }))
      .catch(() => setFailed(true));
  }, []);

  const result = useMemo(() => {
    if (!data) return null;
    const open = simulate(data.prices, lead, VARIANCE, "continuous");
    const runs = Array.from({ length: RUNS }, (_, seed) => simulate(data.prices, lead, VARIANCE, "batch", seed + 1));
    const sealed = runs.reduce((sum, r) => sum + r.profit, 0) / RUNS;
    // Draw the run closest to the average, so the picture and the number agree.
    const typical = runs.reduce((a, b) => (Math.abs(a.profit - sealed) <= Math.abs(b.profit - sealed) ? a : b));
    return { open, sealed, typical, less: Math.round((1 - sealed / open.profit) * 100) };
  }, [data, lead]);

  const line = useMemo(() => {
    if (!data) return "";
    const { prices } = data.prices;
    const every = Math.ceil(prices.length / 700);
    const picked = prices.filter((_, i) => i % every === 0);
    const [low, high] = [Math.min(...picked), Math.max(...picked)];
    return picked
      .map((p, i) => `${i ? "L" : "M"}${((i / (picked.length - 1)) * W).toFixed(1)} ${(58 - ((p - low) / (high - low)) * 56).toFixed(1)}`)
      .join("");
  }, [data]);

  if (failed) return <p className="lede">The recorded prices didn&apos;t load. Refresh to try again.</p>;
  const span = data ? data.prices.prices.length * data.prices.step : 1;
  const minutes = Math.round(span / 60_000);
  const ticks = (run: Run | undefined) =>
    run?.hits.map((h) => `M${((h.at / span) * W).toFixed(1)} 60V${60 - Math.min(1, 0.22 + h.cents / 14) * 60}`).join("") ?? "";

  return (
    <div className="snipers">
      <div className="snipers-control">
        <label htmlFor="lead">The sniper sees every price</label>
        <output htmlFor="lead">{lead} ms early</output>
        <input
          id="lead"
          type="range"
          className="plain-range"
          min={0}
          max={LEADS.length - 1}
          value={at}
          aria-valuetext={`${lead} milliseconds early`}
          style={{ "--at": at / (LEADS.length - 1) } as React.CSSProperties}
          onChange={(e) => setAt(Number(e.target.value))}
        />
      </div>

      <figure className="strips" aria-busy={!result}>
        <div className="strip">
          <p>
            <strong>Open order book</strong>
            <b>{result ? dollars(result.open.profit) : "…"}</b>
            <span>{result ? `taken in ${result.open.hits.length} snipes` : ""}</span>
          </p>
          <svg viewBox={`0 0 ${W} 60`} preserveAspectRatio="none" aria-hidden="true">
            <path className="strip-hits" d={ticks(result?.open)} />
          </svg>
        </div>
        <div className="strip strip-price">
          <p>
            <strong>SOL price</strong>
            <span>{minutes} minutes</span>
          </p>
          <svg viewBox={`0 0 ${W} 60`} preserveAspectRatio="none" aria-hidden="true">
            <path className="strip-line" d={line} />
          </svg>
        </div>
        <div className="strip">
          <p>
            <strong>Uncross</strong>
            <b>{result ? dollars(result.sealed) : "…"}</b>
            <span>{result ? `${result.less}% less, in ${result.typical.hits.length} snipes` : ""}</span>
          </p>
          <svg viewBox={`0 0 ${W} 60`} preserveAspectRatio="none" aria-hidden="true">
            <path className="strip-hits" d={ticks(result?.typical)} />
          </svg>
        </div>
        <figcaption>
          A simulation, not trading results. It replays {minutes} minutes of SOL prices we recorded from Pyth on 21
          December 2026. In both markets one maker quotes 100 shares a side, a cent from fair value, and one sniper takes
          any quote that has gone stale. The Uncross figure is the average of {RUNS} random bell sequences. Before fees.
        </figcaption>
      </figure>
    </div>
  );
}
