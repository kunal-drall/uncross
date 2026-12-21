"use client";

import { useEffect, useRef, useState } from "react";
import { price } from "@/lib/format.ts";
import { type LiveMarket, useMarket, useStatus } from "@/lib/live.ts";
import type { MarketInfo } from "@/lib/markets.ts";
import { type Fill, runStage } from "@/lib/stage.ts";
import { DOWN, Outcome, Phase, type Side, UP } from "@/lib/uncross/constants.ts";

const none: Fill[] = [];

export function Stage(props: {
  live: LiveMarket;
  info: MarketInfo;
  side?: Side;
  onSide?: (side: Side) => void;
  fills?: Fill[];
}) {
  const { live, info, side, onSide } = props;
  const canvas = useRef<HTMLCanvasElement>(null);
  const fills = useRef(none);
  fills.current = props.fills ?? none;
  const market = useMarket(live);
  const status = useStatus(live);

  useEffect(
    () => runStage(canvas.current!, live, { decimals: info.decimals, fills: () => fills.current, compact: false }),
    [live, info],
  );

  const up = market?.lastPrice ?? 50;
  const settled = market?.phase === Phase.Idle && market.history[0]?.round === market.round ? market.history[0] : null;
  const strike = market?.strike ? price(market.strike, info.decimals) : "…";
  const field = (s: Side, name: string, cents: number, rule: string) => (
    <button
      type="button"
      className={`field field-${name.toLowerCase()}`}
      aria-pressed={onSide ? side === s : undefined}
      onClick={() => onSide?.(s)}
      disabled={!onSide}
    >
      <span className="field-name">{name}</span>
      <span className="field-price">{market && !settled ? `${cents}¢` : " "}</span>
      <span className="field-rule">{rule}</span>
    </button>
  );

  return (
    <section className="stage" aria-label={`${info.name} market`} data-picks={onSide ? "yes" : "no"}>
      <canvas ref={canvas} className="stage-canvas" role="img" aria-label={`${info.name} price against ${strike}`} />
      {field(UP, "Up", up, `$1 if ${info.name} closes at ${strike} or higher`)}
      {field(DOWN, "Down", 100 - up, `$1 if it closes lower`)}
      {settled && (
        <p className="verdict" role="status" data-winner={settled.outcome === Outcome.Down ? "down" : "up"}>
          {settled.outcome === Outcome.Up ? "Up wins" : settled.outcome === Outcome.Down ? "Down wins" : "Round voided"}
          <small>
            Closed at {price(settled.close, info.decimals)}. <NextRound live={live} />
          </small>
        </p>
      )}
      {status !== "live" && (
        <p className="stage-status" role="status">
          {status === "stale" ? "Lost the feed. Reconnecting…" : "Connecting to the rollup…"}
        </p>
      )}
    </section>
  );
}

function NextRound({ live }: { live: LiveMarket }) {
  const left = useCountdown(live, () => (live.market?.nextTs ?? 0) * 1_000);
  return <>{left > 0 ? `Next round in ${left}` : "Opening the next round…"}</>;
}

/** Whole seconds until a moment on the rollup's clock. */
export function useCountdown(live: LiveMarket, target: () => number): number {
  const [left, setLeft] = useState(0);
  const read = useRef(target);
  read.current = target;
  useEffect(() => {
    const update = () => setLeft(Math.max(0, Math.ceil((read.current() - live.now()) / 1_000)));
    update();
    const timer = setInterval(update, 200);
    return () => clearInterval(timer);
  }, [live]);
  return left;
}
