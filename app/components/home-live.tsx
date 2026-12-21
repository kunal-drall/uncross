"use client";

import Link from "next/link";
import { count, plural, signedUsd, usd } from "@/lib/format.ts";
import { liveMarket, useMarket } from "@/lib/live.ts";
import { MARKETS } from "@/lib/markets.ts";
import { DOLLAR, Phase } from "@/lib/uncross/constants.ts";
import { Stage, useCountdown } from "./stage.tsx";

const HOUSE_START = 250_000 * DOLLAR;

export function HeroStage() {
  return <Stage live={liveMarket(0)} info={MARKETS[0]} />;
}

/** What the program has taken so far, read from the three markets on the rollup. */
export function Totals() {
  const markets = [useMarket(liveMarket(0)), useMarket(liveMarket(1)), useMarket(liveMarket(2))];
  const ready = markets.every((m) => m !== null);
  const sum = (f: (m: NonNullable<(typeof markets)[number]>) => number) =>
    markets.reduce((total, m) => total + (m ? f(m) : 0), 0);
  const rows = [
    ["Shares traded", ready ? count(sum((m) => m.volume)) : "…"],
    ["Fees collected", ready ? usd(sum((m) => m.fees)) : "…"],
    ["House result", ready ? signedUsd(sum((m) => m.houseEquity - HOUSE_START)) : "…"],
    ["Bells rung", ready ? count(sum((m) => m.serial)) : "…"],
  ];
  return (
    <dl className="totals">
      {rows.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function NextUp() {
  const live = liveMarket(0);
  const market = useMarket(live);
  const open = market?.phase === Phase.Open;
  const left = useCountdown(live, () => ((open ? market.lockTs : (market?.nextTs ?? 0)) as number) * 1_000);
  return (
    <section className="next-up">
      <h2>
        {!market
          ? "The next round is about to open."
          : open
            ? `This round takes orders for ${plural(left, "more second")}.`
            : left > 0
              ? `The next round opens in ${plural(left, "second")}.`
              : "The next round is opening."}
      </h2>
      <Link className="primary" href="/trade">
        Take a seat
      </Link>
    </section>
  );
}
