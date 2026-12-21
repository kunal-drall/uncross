"use client";

import { useEffect, useRef, useState } from "react";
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
  const syncing = useRef(false);
  /** The round this seat was last brought up to date in. */
  const syncedRound = useRef(0);
  const [fills, setFills] = useState<Fill[]>([]);
  const lastSerial = useRef(-1);

  const open = !!seat && (seat.openMask & (1 << id)) !== 0;
  const cleared = !!view && view.orderQty > 0 && market?.sealedOrders === 0;
  const settled = open && !!market && (market.phase === Phase.Idle || syncedRound.current < market.round);
  const due = stage === "ready" && !!market && (cleared || settled);

  useEffect(() => {
    if (!due || syncing.current) return;
    const round = live.market!.round;
    syncing.current = true;
    trader
      .sync(id)
      .then(trader.refresh)
      .then(() => void (syncedRound.current = round))
      .catch(() => {})
      .finally(() => void (syncing.current = false));
  }, [due, live, id, market?.serial, market?.phase]);

  useEffect(() => {
    if (!view || !market) return;
    if (lastSerial.current === -1 || view.fillSerial === lastSerial.current) {
      lastSerial.current = view.fillSerial;
      return;
    }
    const bell = market.tape.find((t) => t.serial === view.fillSerial);
    if (!bell) return;
    lastSerial.current = view.fillSerial;
    if (view.fillQty === 0) return;
    const { fillPrice: price, fillSide: side, fillQty: qty } = view;
    setFills((f) => [...f.slice(-40), { ts: bell.ts, oracle: bell.oracle, round: bell.round, price, side, qty }]);
  }, [view, market]);

  useEffect(() => {
    if (stage !== "ready") return;
    const timer = setInterval(trader.keepWarm, 15_000);
    return () => clearInterval(timer);
  }, [stage]);

  return fills;
}
