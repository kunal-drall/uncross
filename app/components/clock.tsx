"use client";

import { type LiveMarket, useMarket } from "@/lib/live.ts";
import { Phase } from "@/lib/uncross/constants.ts";
import { useCountdown } from "./stage.tsx";

export function Clock({ live }: { live: LiveMarket }) {
  const market = useMarket(live);
  const left = useCountdown(live, () => {
    const m = live.market;
    if (!m) return 0;
    return (m.phase === Phase.Open ? m.lockTs : m.phase === Phase.Locked ? m.closeTs : m.nextTs) * 1_000;
  });
  const label = !market
    ? "Connecting"
    : market.halted && market.phase === Phase.Idle
      ? "Paused"
      : market.phase === Phase.Open
        ? "Orders close in"
        : market.phase === Phase.Locked
          ? "Settles in"
          : "Next round in";
  return (
    <p className="clock">
      <span>{label}</span>
      <strong>{market ? `0:${String(left).padStart(2, "0")}` : "–"}</strong>
    </p>
  );
}
