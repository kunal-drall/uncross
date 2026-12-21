"use client";

import { count, price } from "@/lib/format.ts";
import type { MarketInfo } from "@/lib/markets.ts";
import type { Clear, Market } from "@/lib/uncross/accounts.ts";
import { Outcome } from "@/lib/uncross/constants.ts";

const time = (c: Clear) => new Date(c.ts * 1_000).toLocaleTimeString([], { hour12: false });

export function Tape({ market, info, rows = 9 }: { market: Market; info: MarketInfo; rows?: number }) {
  return (
    <table className="tape">
      <caption className="sr">The most recent bells</caption>
      <thead>
        <tr>
          <th scope="col">Bell</th>
          <th scope="col">Up</th>
          <th scope="col">Shares</th>
          <th scope="col">Orders</th>
          <th scope="col">{info.name}</th>
        </tr>
      </thead>
      <tbody>
        {market.tape.slice(0, rows).map((c) => (
          <tr key={c.serial} data-traded={c.volume > 0}>
            <td>{time(c)}</td>
            <td>{c.price}¢</td>
            <td>{count(c.volume)}</td>
            <td>{c.orders}</td>
            <td>{price(c.oracle, info.decimals)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Past rounds, oldest to newest, as the side that won. */
export function Rounds({ market }: { market: Market }) {
  const rounds = market.history.slice().reverse();
  const wins = rounds.filter((r) => r.outcome === Outcome.Up).length;
  if (rounds.length === 0) return <p className="small">The first round is still running.</p>;
  return (
    <div className="rounds">
      <ol aria-label="Past rounds">
        {rounds.map((r) => (
          <li
            key={r.round}
            data-outcome={r.outcome === Outcome.Up ? "up" : r.outcome === Outcome.Down ? "down" : "void"}
            title={`Round ${r.round}: ${r.outcome === Outcome.Up ? "up" : r.outcome === Outcome.Down ? "down" : "void"}`}
          >
            <span className="sr">{r.outcome === Outcome.Up ? "Up" : r.outcome === Outcome.Down ? "Down" : "Void"}</span>
          </li>
        ))}
      </ol>
      <p className="small">
        Up won {wins} of the last {rounds.length}
      </p>
    </div>
  );
}
