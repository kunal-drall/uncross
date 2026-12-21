"use client";

import { useEffect, useRef } from "react";
import type { LiveMarket } from "@/lib/live.ts";
import { Phase } from "@/lib/uncross/constants.ts";

/** How far into the batch we are. In the yellow part, the bell can ring at any moment. */
export function BellBar({ live }: { live: LiveMarket }) {
  const bar = useRef<HTMLDivElement>(null);
  const label = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    let frame = 0;
    let said = "";
    const say = (s: string) => {
      if (s !== said && label.current) label.current.textContent = said = s;
    };
    const draw = () => {
      frame = requestAnimationFrame(draw);
      const m = live.market;
      if (!m || !bar.current) return;
      const { minSlots, jitterSlots } = m.params;
      const open = m.phase === Phase.Open;
      const elapsed = Math.max(0, live.slotNow() - m.batchOpenSlot);
      const at = open ? Math.min(1, elapsed / (minSlots + jitterSlots)) : 0;
      bar.current.style.setProperty("--at", String(at));
      bar.current.style.setProperty("--zone", String(minSlots / (minSlots + jitterSlots)));
      say(!open ? "Waiting for the next round" : elapsed < minSlots ? "Collecting orders" : "The bell can ring any moment");
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [live]);

  return (
    <div className="bellbar">
      <div className="bellbar-track" ref={bar} aria-hidden="true">
        <i />
      </div>
      <span ref={label} />
    </div>
  );
}
