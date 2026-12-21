"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { LiveMarket } from "./live.ts";
import { useMarket } from "./live.ts";
import type { Fill } from "./stage.ts";
import { Phase } from "./uncross/constants.ts";
import { trader, useTrader } from "./trader.ts";

/**
 * Brings bell results home. After a bell or a settlement, the trader's line is copied out of the
 * private book into their own seat. Anyone could send that instruction; the browser just does it.
 */
export function useSeatSync(live: LiveMarket, id: number): Fill[] {
  const market = useMarket(live);
  const { stage, seat } = useTrader();
  const view = seat?.views[id];
  const [fills, setFills] = useState<(Fill & { market: number })[]>([]);
  const syncing = useRef(false);
  const memory = useRef<Record<number, { bell: number; round: number; fill: number }>>({});
  const known = (memory.current[id] ??= { bell: -1, round: 0, fill: -1 });

  const open = !!seat && (seat.openMask & (1 << id)) !== 0;
  const waiting = !!view && view.orderQty > 0;
  const { serial, round, phase } = market ?? { serial: -1, round: 0, phase: Phase.Idle };

  // One copy after every bell that had an order in it, and one after every round with a position.
  const due =
    stage === "ready" &&
    !!market &&
    ((waiting && known.bell !== serial) || (open && (phase === Phase.Idle || known.round < round)));

  useEffect(() => {
    if (!due || syncing.current) return;
    syncing.current = true;
    trader
      .sync(id)
      .then(trader.refresh)
      .then(() => Object.assign(memory.current[id], { bell: serial, round }))
      .catch(() => {})
      .finally(() => void (syncing.current = false));
  }, [due, id, serial, round, phase]);

  useEffect(() => {
    if (!view || !market) return;
    const seen = memory.current[id];
    if (seen.fill === -1) seen.fill = view.fillSerial;
    if (seen.fill === view.fillSerial) return;
    const bell = market.tape.find((t) => t.serial === view.fillSerial);
    if (!bell) return;
    seen.fill = view.fillSerial;
    if (view.fillQty === 0) return;
    const { fillPrice: price, fillSide: side, fillQty: qty } = view;
    const fill = { market: id, ts: bell.ts, oracle: bell.oracle, round: bell.round, price, side, qty };
    setFills((f) => [...f.slice(-40), fill]);
  }, [id, view, market]);

  useEffect(() => {
    if (stage !== "ready") return;
    const timer = setInterval(trader.keepWarm, 15_000);
    return () => clearInterval(timer);
  }, [stage]);

  return useMemo(() => fills.filter((f) => f.market === id), [fills, id]);
}
