import "server-only";
import { createHash, randomBytes } from "node:crypto";
import nacl from "tweetnacl";
import { TEE_URL } from "./uncross/constants.ts";

/** Intel's certificates, from a public mirror. A wrong or tampered one fails the signature chain. */
const CERTIFICATES = "https://pccs.phala.network/tdx/certification/v4";

/**
 * Proves the rollup runs inside a genuine Intel TDX enclave.
 *
 * It sends a random challenge and gets back a signature by the enclave's key, plus a quote signed by
 * the processor. The quote must lead back to Intel's root certificate and must contain the hash of
 * that same key. Together they show that whoever answered holds a key born inside real TDX hardware.
 */
export async function attest() {
  const { getCollateral, verify, Quote } = await import("@phala/dcap-qvl");
  const challenge = randomBytes(64);
  const url = `${TEE_URL}/fast-quote?challenge=${encodeURIComponent(challenge.toString("base64"))}`;
  const answer = (await (await fetch(url, { cache: "no-store" })).json()) as Record<string, string>;
  if (!answer.quote) throw new Error(answer.error ?? "The enclave sent no quote");

  const quote = Buffer.from(answer.quote, "base64");
  const collateral = await getCollateral(CERTIFICATES, quote);
  const { status } = verify(quote, collateral, Math.floor(Date.now() / 1_000));

  const enclaveKey = Buffer.from(answer.pubkey, "base64");
  const signature = Buffer.from(answer.signature, "base64");
  if (!nacl.sign.detached.verify(challenge, signature, enclaveKey)) throw new Error("The challenge was signed wrongly");

  const report = Quote.parse(quote).report.asTd10();
  if (!report) throw new Error("Not a TDX quote");
  const expected = createHash("sha512").update(enclaveKey).digest();
  if (!expected.equals(Buffer.from(report.reportData))) throw new Error("The quote belongs to another key");

  return { status, measurement: Buffer.from(report.mrTd).toString("hex") };
}
