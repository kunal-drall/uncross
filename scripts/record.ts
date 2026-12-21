/**
 * Records live SOL prices from the rollup for the sniper simulation on the home page.
 *
 *   node scripts/record.ts 45                    record 45 minutes, then write app/public/sol-ticks.json
 *   node scripts/record.ts from ticks.csv        pack an earlier recording (name,publishMs,price,...)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { Connection } from "@solana/web3.js";
import { decodeOracle } from "../app/lib/uncross/accounts.ts";
import { TEE_URL } from "../app/lib/uncross/constants.ts";
import { MARKETS } from "./env.ts";

const STEP = 50;
type Tick = { ms: number; price: number };

/** Samples every 50 ms and keeps only the changes, as pairs of [samples since the last one, difference]. */
function pack(ticks: Tick[]) {
  ticks.sort((a, b) => a.ms - b.ms);
  const [first, last] = [ticks[0], ticks.at(-1)!];
  const changes: number[] = [];
  let [price, since, i] = [first.price, 0, 0];
  for (let ms = first.ms + STEP; ms <= last.ms; ms += STEP) {
    while (i + 1 < ticks.length && ticks[i + 1].ms <= ms) i++;
    since++;
    if (ticks[i].price !== price) {
      changes.push(since, ticks[i].price - price);
      [price, since] = [ticks[i].price, 0];
    }
  }
  return { recorded: new Date(first.ms).toISOString(), step: STEP, first: first.price, tail: since, changes };
}

const [what, path] = process.argv.slice(2);
const ticks: Tick[] = [];
if (what === "from") {
  for (const line of readFileSync(path, "utf8").trim().split("\n")) {
    const [name, ms, price] = line.split(",");
    if (name === "SOL") ticks.push({ ms: Number(ms), price: Number(price) });
  }
} else {
  const rollup = new Connection(TEE_URL, { commitment: "processed", wsEndpoint: TEE_URL.replace("https", "wss") });
  rollup.onAccountChange(MARKETS[0].oracle, (a) => void ticks.push(decodeOracle(a.data)));
  await new Promise((r) => setTimeout(r, Number(what ?? 45) * 60_000));
}
const packed = pack(ticks);
writeFileSync("app/public/sol-ticks.json", JSON.stringify(packed));
console.log(packed.recorded, `${packed.changes.length / 2} changes from ${ticks.length} ticks`);
process.exit(0);
