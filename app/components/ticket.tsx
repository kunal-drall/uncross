"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { count, plural, signedUsd, usd } from "@/lib/format.ts";
import { type LiveMarket, useMarket, useOpen } from "@/lib/live.ts";
import type { MarketInfo } from "@/lib/markets.ts";
import type { Market, SeatView } from "@/lib/uncross/accounts.ts";
import { CENT, DOLLAR, DOWN, explain, Phase, type Side, UP } from "@/lib/uncross/constants.ts";
import { requiredLock } from "@/lib/uncross/round.ts";
import { trader, useTrader } from "@/lib/trader.ts";
import { BellBar } from "./bell-bar.tsx";
import { SeatDesk } from "./seat-desk.tsx";

const SIZES = [10, 25, 50, 100];
const NAME = { [UP]: "Up", [DOWN]: "Down" } as const;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function Ticket(props: { live: LiveMarket; info: MarketInfo; side: Side; onSide: (s: Side) => void }) {
  const { live, info, side, onSide } = props;
  const market = useMarket(live);
  const open = useOpen(live);
  const { stage, seat } = useTrader();
  const view = seat?.views[info.id];

  if (stage !== "ready" || !seat || !view) return <SeatDesk />;
  return (
    <div className="ticket">
      <LastResult market={market} view={view} />
      {view.orderQty > 0 ? (
        <Sealed live={live} market={info.id} view={view} />
      ) : (
        <OrderForm {...{ live, info, side, onSide, market, open, view }} balance={seat.balance} />
      )}
      {market && (view.up > 0 || view.down > 0) && <Position {...{ info, market, view, open }} />}
    </div>
  );
}

function OrderForm(props: {
  live: LiveMarket;
  info: MarketInfo;
  market: Market | null;
  open: boolean;
  view: SeatView;
  balance: number;
  side: Side;
  onSide: (s: Side) => void;
}) {
  const { live, info, market, open, view, balance, side, onSide } = props;
  const [picked, setPicked] = useState<number | null>(null);
  const [qty, setQty] = useState(25);
  const [other, setOther] = useState("");
  const choose = (n: number, typed: string) => {
    setQty(n);
    setOther(typed);
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Between rounds the old price means nothing. A new round starts even.
  const last = market && market.phase !== Phase.Idle ? market.lastPrice : 50;
  const going = side === UP ? last : 100 - last;
  // Until the trader moves the slider, the limit follows the market with some room to spare.
  const limit = picked ?? clamp(going + 8, 5, 99);
  const fee = market?.params.feeBps ?? 100;
  const opposite = side === UP ? view.down : view.up;
  const hold = requiredLock(qty, limit, opposite, fee);
  const short = hold > balance;
  const broke = balance < 25 * DOLLAR && view.up === 0 && view.down === 0;

  const submit = useCallback(async () => {
    if (busy || !open || short || qty < 1) return;
    setBusy(true);
    setError(null);
    try {
      await trader.place(info.id, { side, limit, qty });
      await trader.refresh();
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  }, [busy, open, short, qty, side, limit, info.id]);

  useEffect(() => setPicked(null), [side, info.id]);
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLInputElement && e.target.type !== "range";
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "u") onSide(UP);
      else if (e.key === "d") onSide(DOWN);
      else if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement)) void submit();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [onSide, submit]);

  return (
    <form
      className="order"
      data-side={NAME[side].toLowerCase()}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <fieldset className="sides">
        <legend className="sr">Side</legend>
        {([UP, DOWN] as const).map((s) => (
          <label key={s} className={`side side-${NAME[s].toLowerCase()}`}>
            <input type="radio" name="side" checked={side === s} onChange={() => onSide(s)} />
            <span>{NAME[s]}</span>
            <b>{s === UP ? last : 100 - last}¢</b>
          </label>
        ))}
      </fieldset>

      <div className="control">
        <label htmlFor="limit">The most you&apos;ll pay per share</label>
        <output htmlFor="limit">{limit}¢</output>
        <input
          id="limit"
          type="range"
          min={1}
          max={99}
          value={limit}
          style={{ "--limit": limit, "--going": going } as React.CSSProperties}
          onChange={(e) => setPicked(Number(e.target.value))}
        />
        <p className="hint">You pay the batch price, never more than this.</p>
      </div>

      <div className="control">
        <label htmlFor="qty">Shares</label>
        <div className="sizes">
          {SIZES.map((n) => (
            <button key={n} type="button" aria-pressed={!other && qty === n} onClick={() => choose(n, "")}>
              {n}
            </button>
          ))}
          <input
            id="qty"
            inputMode="numeric"
            placeholder="Other"
            value={other}
            onChange={(e) => {
              const typed = e.target.value.replace(/\D/g, "").slice(0, 6);
              choose(clamp(Number(typed), 0, 100_000), typed);
            }}
          />
        </div>
      </div>

      <dl className="sums">
        <div>
          <dt>Held until the bell</dt>
          <dd>{usd(hold)}</dd>
        </div>
        <div>
          <dt>Pays if {NAME[side].toLowerCase()} wins</dt>
          <dd>{usd(qty * DOLLAR)}</dd>
        </div>
      </dl>

      {broke ? (
        <Refill market={info.id} />
      ) : (
        <button className="primary" type="submit" disabled={!open || busy || short || qty < 1}>
          {busy ? "Sealing…" : !open ? "Closed until the next round" : short ? "Not enough balance" : "Seal order"}
        </button>
      )}
      <BellBar live={live} />
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

function Sealed({ live, market, view }: { live: LiveMarket; market: number; view: SeatView }) {
  const [busy, setBusy] = useState(false);
  const cancel = async () => {
    setBusy(true);
    await trader.cancel(market).catch(() => {});
    await trader.refresh().catch(() => {});
    setBusy(false);
  };
  return (
    <div className="sealed" data-side={NAME[view.orderSide as Side].toLowerCase()} role="status">
      <h2>Sealed</h2>
      <p className="sealed-order">
        {count(view.orderQty)} {NAME[view.orderSide as Side].toLowerCase()}, up to {view.orderLimit}¢
      </p>
      <p>Nobody can read this order until the bell. That includes other traders, and us.</p>
      <BellBar live={live} />
      <button type="button" className="quiet" onClick={cancel} disabled={busy}>
        {busy ? "Taking it back…" : "Take it back"}
      </button>
    </div>
  );
}

/** What the last bell did for this trader. */
function LastResult({ market, view }: { market: Market | null; view: SeatView }) {
  const start = useRef(view.fillSerial);
  const [dismissed, dismiss] = useState(0);
  const bell = useMemo(() => market?.tape.find((t) => t.serial === view.fillSerial), [market, view.fillSerial]);
  if (view.fillSerial === start.current || view.fillSerial === dismissed || view.orderQty > 0 || !bell) return null;

  const side = view.fillSide as Side;
  const paid = view.fillQty > 0 ? view.fillPrice : side === UP ? bell.price : 100 - bell.price;
  const saved = (view.fillLimit - paid) * view.fillQty * CENT;
  return (
    <div className="result" role="status" data-filled={view.fillQty > 0}>
      <button type="button" className="dismiss" aria-label="Dismiss" onClick={() => dismiss(view.fillSerial)}>
        ×
      </button>
      {view.fillQty > 0 ? (
        <>
          <strong>
            {view.fillQty < view.fillAsked && `${count(view.fillQty)} of `}
            {count(view.fillAsked)} {NAME[side].toLowerCase()} at {paid}¢
          </strong>
          <p>
            {saved > 0
              ? `You offered ${view.fillLimit}¢. Everyone in the batch paid ${paid}¢, so ${usd(saved)} came back.`
              : `Everyone in the batch paid ${paid}¢.`}
          </p>
        </>
      ) : (
        <>
          <strong>No fill</strong>
          <p>
            {NAME[side]} went for {paid}¢ and your limit was {view.fillLimit}¢. Your money is back.
          </p>
        </>
      )}
    </div>
  );
}

function Position({ info, market, view, open }: { info: MarketInfo; market: Market; view: SeatView; open: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const side: Side = view.up > 0 ? UP : DOWN;
  const qty = Math.max(view.up, view.down);
  const each = side === UP ? market.lastPrice : 100 - market.lastPrice;
  const worth = qty * each * CENT;

  // One share of each side is worth exactly a dollar, so buying the other side sells this one.
  const cashOut = async () => {
    setBusy(true);
    setError(null);
    try {
      await trader.place(info.id, { side: side === UP ? DOWN : UP, limit: 99, qty });
      await trader.refresh();
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="position" data-side={NAME[side].toLowerCase()} aria-label="Your position">
      <h2>
        You hold {count(qty)} {NAME[side].toLowerCase()}
      </h2>
      <button type="button" className="quiet small-button" onClick={cashOut} disabled={!open || busy || view.orderQty > 0}>
        Sell at the bell
      </button>
      <p>
        Cost {usd(view.spent)}, worth {usd(worth)} now{" "}
        <b data-sign={worth >= view.spent ? "up" : "down"}>{signedUsd(worth - view.spent)}</b>
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function Refill({ market }: { market: number }) {
  const [state, setState] = useState<"idle" | "busy" | string>("idle");
  const refill = async () => {
    setState("busy");
    try {
      await trader.rebuy(market);
      await trader.refresh();
      setState("idle");
    } catch (e) {
      setState(explain(e));
    }
  };
  return (
    <>
      <button type="button" className="primary" onClick={refill} disabled={state === "busy"}>
        {state === "busy" ? "Refilling…" : `Refill with ${plural(1_000, "test dollar")}`}
      </button>
      {state !== "idle" && state !== "busy" && (
        <p className="error" role="alert">
          {state}
        </p>
      )}
    </>
  );
}
