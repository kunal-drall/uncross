"use client";

import { useState } from "react";
import { count, plural } from "@/lib/format.ts";
import { DOWN, type Side, UP } from "@/lib/uncross/constants.ts";
import { type Cross, findCross } from "@/lib/uncross/engine.ts";
import { CrossChart } from "./cross.tsx";

type Order = { side: Side; limit: number; qty: number };
type Opened = { up: number[]; down: number[]; cross: Cross | null; others: Order[]; mine: Order; round: number };

// The first batch is fixed so the page renders the same everywhere. Later ones are random.
const FIRST: Order[] = [
  { side: UP, limit: 61, qty: 40 },
  { side: DOWN, limit: 52, qty: 55 },
  { side: UP, limit: 55, qty: 70 },
  { side: DOWN, limit: 44, qty: 60 },
  { side: UP, limit: 48, qty: 35 },
  { side: DOWN, limit: 47, qty: 45 },
  { side: UP, limit: 58, qty: 25 },
  { side: DOWN, limit: 38, qty: 80 },
];

function batch(): Order[] {
  const fair = 30 + Math.random() * 40;
  return FIRST.map((_, i) => {
    const side = i % 2 ? DOWN : UP;
    const worth = side === UP ? fair : 100 - fair;
    return {
      side,
      limit: Math.min(97, Math.max(3, Math.round(worth + (Math.random() - 0.45) * 22))),
      qty: 5 * Math.round(4 + Math.random() * 14),
    };
  });
}

/** The program's own matching, run in the page. */
export function Ring() {
  const [others, setOthers] = useState(FIRST);
  const [side, setSide] = useState<Side>(UP);
  const [limit, setLimit] = useState(64);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [round, setRound] = useState(1);

  const ring = () => {
    const mine = { side, limit, qty: 50 };
    const [up, down] = [new Array<number>(100).fill(0), new Array<number>(100).fill(0)];
    for (const o of [...others, mine]) (o.side === UP ? up : down)[o.limit] += o.qty;
    setOpened({ up, down, cross: findCross(up, down, 50), others, mine, round });
  };
  const again = () => {
    setOthers(batch());
    setOpened(null);
    setRound(round + 1);
  };

  const cross = opened?.cross;
  const paid = cross ? (side === UP ? cross.price : 100 - cross.price) : null;
  const filled = paid !== null && limit >= paid;
  const outcome = !opened
    ? null
    : paid === null
      ? "The two sides never met, so nobody traded."
      : filled && limit === paid
        ? `The price landed exactly on your limit, so you share what's left at ${paid}¢ with everyone else there.`
        : filled
          ? `You offered up to ${limit}¢ and paid ${paid}¢, the same as everyone else on your side.`
          : `Your side paid ${paid}¢. You wouldn't go above ${limit}¢, so you kept your money.`;

  return (
    <div className="ring">
      <div className="ring-order" data-side={side === UP ? "up" : "down"}>
        <fieldset className="sides" disabled={!!opened}>
          <legend className="sr">Your side</legend>
          {([UP, DOWN] as const).map((s) => (
            <label key={s} className={`side ${s === UP ? "side-up" : "side-down"}`}>
              <input type="radio" name="ring-side" checked={side === s} onChange={() => setSide(s)} />
              {s === UP ? "Up" : "Down"}
            </label>
          ))}
        </fieldset>
        <div className="control">
          <label htmlFor="ring-limit">The most you&apos;ll pay for each of 50 shares</label>
          <output htmlFor="ring-limit">{limit}¢</output>
          <input
            id="ring-limit"
            type="range"
            className="plain-range"
            min={5}
            max={95}
            value={limit}
            disabled={!!opened}
            style={{ "--at": (limit - 5) / 90 } as React.CSSProperties}
            onChange={(e) => setLimit(Number(e.target.value))}
          />
        </div>
        <button type="button" className="primary" onClick={opened ? again : ring}>
          {opened ? "Seal another batch" : "Ring the bell"}
        </button>
        <p className="ring-outcome" role="status">
          {outcome ?? "Eight other orders are waiting. You can't see them, and they can't see yours."}
        </p>
      </div>
      <div className="ring-book">
        {opened ? (
          <CrossChart
            up={opened.up}
            down={opened.down}
            cross={opened.cross}
            bell={opened.round}
            mark={{ limit: opened.mine.side === UP ? opened.mine.limit : 100 - opened.mine.limit, label: "you" }}
          />
        ) : (
          <ul className="envelopes" aria-label="Sealed orders">
            {others.map((o, i) => (
              <li key={i}>
                <span className="sr">Sealed order</span>
              </li>
            ))}
            <li className="envelope-mine">Yours</li>
          </ul>
        )}
        {opened && cross && (
          <p className="small">
            {plural(opened.others.length + 1, "order")}, {count(cross.volume)} shares each way, one price.
          </p>
        )}
      </div>
    </div>
  );
}
