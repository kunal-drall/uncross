"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { strike } from "@/lib/bell-sound.ts";
import { signedUsd, usd } from "@/lib/format.ts";
import { liveMarket, useMarket } from "@/lib/live.ts";
import { MARKETS } from "@/lib/markets.ts";
import { trader, useTrader } from "@/lib/trader.ts";
import { CENT, type Side, UP } from "@/lib/uncross/constants.ts";
import { useSeatSync } from "@/lib/use-seat.ts";
import { Clock } from "./clock.tsx";
import { CrossChart } from "./cross.tsx";
import { Logo } from "./logo.tsx";
import { Peek } from "./peek.tsx";
import { Stage } from "./stage.tsx";
import { Rounds, Tape } from "./tape.tsx";
import { Ticket } from "./ticket.tsx";

export function Desk() {
  const [id, setId] = useState(0);
  const [side, setSide] = useState<Side>(UP);
  const [sound, setSound] = useState(false);
  const info = MARKETS[id];
  const live = liveMarket(id);
  const market = useMarket(live);
  const { seat, stage } = useTrader();
  const fills = useSeatSync(live, id);

  useEffect(() => void trader.restore(), []);

  const last = fills.at(-1);
  const heard = useRef<typeof last>(undefined);
  useEffect(() => {
    if (last && last !== heard.current && sound) strike();
    heard.current = last;
  }, [last, sound]);

  const view = seat?.views[id];
  const open = view && market ? (view.up * market.lastPrice + view.down * (100 - market.lastPrice)) * CENT : 0;
  const held = seat ? heldInOrders(seat.views) : 0;
  const total = seat ? seat.balance + open + held : 0;
  const bell = market?.tape[0];

  return (
    <div className="desk-page">
      <header className="bar">
        <Logo />
        <nav className="markets" aria-label="Markets">
          {MARKETS.map((m) => (
            <button key={m.id} type="button" aria-pressed={m.id === id} onClick={() => setId(m.id)}>
              {m.name}
            </button>
          ))}
        </nav>
        <Clock live={live} />
        <div className="bar-end">
          {seat && stage === "ready" && (
            <p className="purse">
              <strong>{usd(total)}</strong>
              <small data-sign={total >= seat.deposited ? "up" : "down"}>{signedUsd(total - seat.deposited)}</small>
            </p>
          )}
          <button
            type="button"
            className="quiet small-button"
            aria-pressed={sound}
            onClick={() => {
              setSound(!sound);
              if (!sound) strike(0.1);
            }}
          >
            {sound ? "Bell on" : "Bell off"}
          </button>
          {stage === "ready" && (
            <button
              type="button"
              className="quiet small-button"
              disabled={!!seat?.openMask}
              title={seat?.openMask ? "Finish your open positions first" : "Move your balance back to Solana"}
              onClick={() => void trader.leave()}
            >
              Cash out
            </button>
          )}
        </div>
      </header>

      <main className="desk-main">
        <Stage live={live} info={info} side={side} onSide={setSide} fills={fills} />
        <Ticket live={live} info={info} side={side} onSide={setSide} />
      </main>

      <section className="under">
        <div>
          <h2>The last bell</h2>
          {market && bell ? (
            <>
              <p className="lede">
                {bell.volume > 0
                  ? `${bell.orders} sealed ${bell.orders === 1 ? "order" : "orders"} opened together and met the house at ${bell.price}¢.`
                  : bell.orders > 0
                    ? "The two sides didn't meet, so nobody traded."
                    : "Nobody had an order in, so the bell passed quietly."}
              </p>
              <CrossChart
                up={market.depthUp}
                down={market.depthDown}
                cross={bell.volume > 0 ? { price: bell.price, volume: bell.volume } : null}
                bell={bell.serial}
              />
            </>
          ) : (
            <p className="lede">Waiting for the first bell.</p>
          )}
        </div>
        <div>
          <h2>Bells</h2>
          {market && <Tape market={market} info={info} />}
          {market && <Rounds market={market} />}
        </div>
        <div>
          <h2>Can anyone see your order?</h2>
          <Peek market={id} />
        </div>
      </section>

      <footer className="foot">
        <p>Test money on Solana devnet. Prices from Pyth. Not an offer to trade anything real.</p>
        <nav aria-label="More">
          <Link href="/">How it works</Link>
          <Link href="/proof">Check the bells yourself</Link>
        </nav>
      </footer>
    </div>
  );
}

const heldInOrders = (views: { orderQty: number; orderLimit: number }[]) =>
  views.reduce((sum, v) => sum + Math.ceil(v.orderQty * v.orderLimit * CENT * 1.01), 0);
