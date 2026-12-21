import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import type { Params } from "../app/lib/uncross/accounts.ts";
import { DOLLAR } from "../app/lib/uncross/constants.ts";

export const BASE_URL = process.env.SOLANA_RPC ?? "https://rpc.magicblock.app/devnet";
export const base = new Connection(BASE_URL, "confirmed");

const load = (path: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8"))));

/** A named key in .keys/, created on first use. The folder is ignored by git. */
export function key(name: string): Keypair {
  const path = `.keys/${name}.json`;
  if (!existsSync(path)) {
    mkdirSync(".keys", { recursive: true });
    writeFileSync(path, JSON.stringify([...Keypair.generate().secretKey]));
    chmodSync(path, 0o600);
  }
  return load(path);
}
export const wallet = () => load(`${homedir()}/.config/solana/id.json`);

export const FAUCET = 1_000 * DOLLAR;

/**
 * Volatility bounds are squared returns per second, in billionths. The floors come from recorded
 * Pyth ticks on a quiet evening, measured over 60-second windows.
 */
export const PARAMS: Params = {
  varFloor: 4_800_000_000,
  varCeil: 1_000_000_000_000,
  minSlots: 150,
  jitterSlots: 250,
  roundSecs: 60,
  lockSecs: 6,
  restSecs: 8,
  houseMax: 1_200,
  feeBps: 100,
  halfSpread: 1,
};

const HOUSE = 250_000 * DOLLAR;
const RESERVE = 20_000_000 * DOLLAR;
const quieter: Params = { ...PARAMS, varFloor: 3_600_000_000 };

export const MARKETS = [
  { id: 0, symbol: "SOL/USD", oracle: "ENYwebBThHzmzwPLAQvCucUTsjyfBSZdD9ViXksS4jPu", params: PARAMS },
  { id: 1, symbol: "BTC/USD", oracle: "71wtTRDY8Gxgw56bXFt2oc6qeAbTxzStdNiC425Z51sr", params: quieter },
  { id: 2, symbol: "ETH/USD", oracle: "5vaYr1hpv8yrSpu8w3K95x22byYxUJCCNCSYJtqVWPvG", params: quieter },
].map((m) => ({ ...m, oracle: new PublicKey(m.oracle), house: HOUSE, reserve: RESERVE }));

export const link = (kind: "tx" | "address", id: string) => `https://explorer.solana.com/${kind}/${id}?cluster=devnet`;
