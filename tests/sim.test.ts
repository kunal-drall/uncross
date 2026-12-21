import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { type Recording, simulate, unpack } from "../app/lib/sim.ts";

const recording = JSON.parse(readFileSync("app/public/sol-ticks.json", "utf8")) as Recording;
const prices = unpack(recording);
const VARIANCE = 4_800_000_000;

test("the recording unpacks to one price every 50 ms", () => {
  const samples = recording.changes.reduce((n, v, i) => (i % 2 ? n : n + v), 1 + recording.tail);
  assert.equal(prices.prices.length, samples);
  assert.ok(prices.prices.every((p) => Number.isSafeInteger(p) && p > 0));
});

test("a sniper with no head start earns nothing in either market", () => {
  assert.equal(simulate(prices, 0, VARIANCE, "continuous").profit, 0);
  assert.equal(simulate(prices, 0, VARIANCE, "batch").profit, 0);
});

test("sealed batches cut the sniper's take at every head start the page offers", () => {
  for (const lead of [50, 100, 200, 400, 800]) {
    const open = simulate(prices, lead, VARIANCE, "continuous").profit;
    const runs = Array.from({ length: 20 }, (_, i) => simulate(prices, lead, VARIANCE, "batch", i + 1).profit);
    const sealed = runs.reduce((a, b) => a + b) / runs.length;
    console.log(`${lead} ms: $${open.toFixed(0)} in an open book, $${sealed.toFixed(0)} in sealed batches`);
    assert.ok(sealed > 0 && sealed < open / 2);
  }
});
