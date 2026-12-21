import { Connection, type Keypair, PublicKey, Transaction, type TransactionInstruction } from "@solana/web3.js";
import bs58 from "bs58";
import nacl from "tweetnacl";
import { DELEGATION_PROGRAM, TEE_URL } from "./constants.ts";

export type Login = { token: string; expiresAt: number };

/** Proves to the enclave which key is asking. Every private read is checked against that key. */
export async function login(key: Keypair, url = TEE_URL): Promise<Login> {
  const asked = await fetch(`${url}/auth/challenge?pubkey=${key.publicKey.toBase58()}`);
  const { challenge } = (await asked.json()) as { challenge?: string };
  if (!challenge) throw new Error("The enclave sent no challenge");
  const signature = bs58.encode(nacl.sign.detached(new TextEncoder().encode(challenge), key.secretKey));
  const answered = await fetch(`${url}/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pubkey: key.publicKey.toBase58(), challenge, signature }),
  });
  const { token, expiresAt } = (await answered.json()) as Partial<Login>;
  if (!token) throw new Error("The enclave refused the login");
  return { token, expiresAt: expiresAt ?? Date.now() + 60 * 60 * 1_000 };
}

export const rollup = (token: string, url = TEE_URL) =>
  new Connection(`${url}?token=${token}`, {
    commitment: "processed",
    wsEndpoint: `${url.replace(/^http/, "ws")}?token=${token}`,
    disableRetryOnRateLimit: true,
  });

export async function send(
  connection: Connection,
  instructions: TransactionInstruction[],
  payer: Keypair,
  others: Keypair[] = [],
  blockhash?: string,
): Promise<string> {
  const tx = new Transaction().add(...instructions);
  tx.feePayer = payer.publicKey;
  tx.recentBlockhash = blockhash ?? (await connection.getLatestBlockhash("processed")).blockhash;
  tx.sign(payer, ...others.filter((k) => !k.publicKey.equals(payer.publicKey)));
  return connection.sendRawTransaction(tx.serialize(), { preflightCommitment: "processed" });
}

/** Waits for a signature by polling, which works the same on Solana and on the rollup. */
export async function confirm(connection: Connection, signature: string, seconds = 45): Promise<void> {
  const end = Date.now() + seconds * 1_000;
  for (let wait = 150; Date.now() < end; wait = Math.min(wait * 1.4, 1_500)) {
    const { value } = await connection.getSignatureStatuses([signature]);
    const status = value[0];
    if (status?.err) throw new Error(`Transaction failed: ${JSON.stringify(status.err)}`);
    if (status?.confirmationStatus && status.confirmationStatus !== "processed") return;
    if (status && connection.rpcEndpoint.includes("tee")) return;
    await new Promise((r) => setTimeout(r, wait));
  }
  throw new Error("Timed out waiting for the transaction");
}

export async function until<T>(read: () => Promise<T | null | undefined | false>, seconds = 45): Promise<T> {
  const end = Date.now() + seconds * 1_000;
  while (Date.now() < end) {
    const value = await read().catch(() => null);
    if (value) return value;
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error("Timed out");
}

export const isDelegated = async (base: Connection, account: PublicKey) =>
  (await base.getAccountInfo(account, "confirmed"))?.owner.equals(DELEGATION_PROGRAM) ?? false;
