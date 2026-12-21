import { fairCents } from "./uncross/engine.ts";

/**
 * One sniper, one market maker, and the same recorded prices, in two kinds of market.
 *
 * The maker quotes a cent either side of fair value, for `size` shares a side, off a price that is
 * `leadMs` older than the one the sniper sees. In a continuous market the sniper can hit any quote
 * the moment it is stale. In a batch market both keep their orders current the whole time, but
 * orders only trade when the bell rings. Profit is measured against fair value at that instant,
 * before fees, and is exactly what the maker loses.
 */
export type Prices = { step: number; prices: number[] };
/** What scripts/record.ts writes: the first price, then [samples since the last change, difference]. */
export type Recording = { recorded: string; step: number; first: number; tail: number; changes: number[] };

export function unpack({ step, first, tail, changes }: Recording): Prices {
  const prices = [first];
  let price = first;
  for (let i = 0; i < changes.length; i += 2) {
    for (let n = 1; n < changes[i]; n++) prices.push(price);
    prices.push((price += changes[i + 1]));
  }
  for (let n = 0; n < tail; n++) prices.push(price);
  return { step, prices };
}
export type Hit = { at: number; cents: number };
/** Profit is in dollars. */
export type Run = { profit: number; hits: Hit[] };

export const RULES = { roundMs: 60_000, lockMs: 6_000, restMs: 8_000, spread: 1, size: 100 };
/** The live program's bell: 150 slots, plus up to 250 more, at about 10.5 ms each. */
const BELL = { min: 1_575, jitter: 2_625 };

function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export function simulate(data: Prices, leadMs: number, variance: number, kind: "continuous" | "batch", seed = 7): Run {
  const { step, prices } = data;
  const lead = Math.round(leadMs / step);
  const cycle = RULES.roundMs + RULES.restMs;
  const next = random(seed);
  const run: Run = { profit: 0, hits: [] };

  for (let start = 0; start + RULES.roundMs <= prices.length * step; start += cycle) {
    const open = start / step;
    const strike = prices[open];
    const last = open + (RULES.roundMs - RULES.lockMs) / step;
    const fair = (i: number, now: number) =>
      fairCents(prices[Math.max(open, i)], strike, variance, start + RULES.roundMs - now * step);

    /** What the sniper earns by trading at moment `i`, in cents a share. */
    const edge = (i: number) => {
      const [stale, truth] = [fair(i - lead, i), fair(i, i)];
      return Math.max(0, Math.abs(truth - stale) - RULES.spread);
    };
    const hit = (i: number) => {
      const cents = edge(i);
      if (cents === 0) return false;
      run.profit += (cents * RULES.size) / 100;
      run.hits.push({ at: i * step, cents });
      return true;
    };

    if (kind === "batch") {
      const wait = () => Math.round((BELL.min + next() * BELL.jitter) / step);
      for (let i = open + wait(); i < last; i += wait()) hit(i);
    } else {
      // A quote that was hit is gone until the maker has caught up with the price that was used.
      for (let i = open + 1; i < last; i++) if (hit(i)) i += lead;
    }
  }
  return run;
}
