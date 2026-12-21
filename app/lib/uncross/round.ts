import type { Clear, Params, Round } from "./accounts.ts";
import { CENT } from "./constants.ts";

/** Repeats the program's own calculation of when a bell was due, from the seed it published. */
export async function bellDelay(seed: Uint8Array, round: number, batch: number, p: Params): Promise<number> {
  const input = new Uint8Array(38);
  input.set(seed);
  const view = new DataView(input.buffer);
  view.setUint32(32, round, true);
  view.setUint16(36, batch, true);
  const hash = new DataView(await crypto.subtle.digest("SHA-256", input));
  return p.minSlots + Number(hash.getBigUint64(0, true) % BigInt(Math.max(p.jitterSlots, 1)));
}

/** True when a recorded bell matches the seed revealed after its round. */
export const verifyBell = async (clear: Clear, round: Round, p: Params) =>
  clear.openSlot + (await bellDelay(round.seed, clear.round, clear.batch, p)) === clear.bellSlot;

/** What an order takes from the balance until the bell: its worst price plus the fee, rounded up. */
export function requiredLock(qty: number, limit: number, opposite: number, feeBps: number): number {
  const cost = Math.max(0, qty - opposite) * limit * CENT;
  return cost + Math.ceil((cost * feeBps) / 10_000);
}
