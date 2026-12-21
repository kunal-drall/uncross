/** Writes the sponsor key to app/.env.local, which git ignores. Prints only the public address. */
import { chmodSync, writeFileSync } from "node:fs";
import bs58 from "bs58";
import { base, key } from "./env.ts";
const sponsor = key("sponsor");
writeFileSync("app/.env.local", `SPONSOR_KEY=${bs58.encode(sponsor.secretKey)}\n`);
chmodSync("app/.env.local", 0o600);
console.log("sponsor", sponsor.publicKey.toBase58(), (await base.getBalance(sponsor.publicKey)) / 1e9, "SOL");
