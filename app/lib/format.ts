import { DOLLAR } from "./uncross/constants.ts";

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export const usd = (micro: number) => money.format(micro / DOLLAR);
export const signedUsd = (micro: number) => `${micro < 0 ? "−" : "+"}${money.format(Math.abs(micro) / DOLLAR)}`;
export const count = (n: number) => n.toLocaleString("en-US");
/** Oracle prices carry eight decimals. */
export const price = (raw: number, decimals: number) =>
  (raw / 1e8).toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
export const short = (key: string) => `${key.slice(0, 4)}…${key.slice(-4)}`;
export const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
export const explorer = (kind: "tx" | "address", id: string) =>
  `https://explorer.solana.com/${kind}/${id}?cluster=devnet`;
export const plural = (n: number, one: string, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
