import "server-only";
import { Connection, Keypair, PublicKey, Transaction, type TransactionInstruction } from "@solana/web3.js";
import bs58 from "bs58";
import { decodeExchange } from "./uncross/accounts.ts";
import { exchangePda } from "./uncross/constants.ts";

const RPC = process.env.SOLANA_RPC ?? "https://rpc.magicblock.app/devnet";
/** Below this the desk stops opening seats, so open ones can still be cashed out. */
export const RESERVE_LAMPORTS = 20_000_000;

export const base = new Connection(RPC, "confirmed");

let cached: Keypair | null = null;
export function sponsor(): Keypair {
  if (!process.env.SPONSOR_KEY) throw new Error("SPONSOR_KEY is not set");
  return (cached ??= Keypair.fromSecretKey(bs58.decode(process.env.SPONSOR_KEY)));
}

let mint: PublicKey | null = null;
export async function exchangeMint(): Promise<PublicKey> {
  if (!mint) {
    const account = await base.getAccountInfo(exchangePda());
    if (!account) throw new Error("The exchange is not deployed");
    mint = decodeExchange(account.data).mint;
  }
  return mint;
}

/** Builds a transaction the sponsor pays for. The owner still has to sign before it can be sent. */
export async function cosign(instructions: TransactionInstruction[]): Promise<string> {
  const key = sponsor();
  const { blockhash } = await base.getLatestBlockhash();
  const tx = new Transaction({ feePayer: key.publicKey, recentBlockhash: blockhash }).add(...instructions);
  tx.partialSign(key);
  return tx.serialize({ requireAllSignatures: false }).toString("base64");
}

const seen = new Map<string, number[]>();
/** A small allowance per visitor. Held in memory, so each server instance counts separately. */
export function allow(visitor: string, limit = 6, windowMs = 10 * 60_000): boolean {
  const now = Date.now();
  const recent = (seen.get(visitor) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= limit) return false;
  recent.push(now);
  seen.set(visitor, recent);
  if (seen.size > 5_000) seen.clear();
  return true;
}
