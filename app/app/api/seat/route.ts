import { PublicKey } from "@solana/web3.js";
import { decodeSeat } from "@/lib/uncross/accounts.ts";
import { PROGRAM_ID, seatPda } from "@/lib/uncross/constants.ts";
import * as ix from "@/lib/uncross/instructions.ts";
import { allow, base, cosign, exchangeMint, RESERVE_LAMPORTS, sponsor } from "@/lib/sponsor.ts";

export const maxDuration = 20;

const refuse = (error: string, status = 400) => Response.json({ error }, { status });

function key(value: unknown): PublicKey | null {
  try {
    return typeof value === "string" && value.length < 50 ? new PublicKey(value) : null;
  } catch {
    return null;
  }
}

/**
 * Pays for a trader's two trips to Solana: taking a seat and cashing out. The server builds both
 * transactions itself, so nobody can get anything else sponsored.
 */
export async function POST(request: Request) {
  const visitor = request.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "local";
  if (!allow(visitor)) return refuse("That's a lot of seats. Try again in ten minutes.", 429);

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const owner = key(body?.owner);
  if (!owner) return refuse("That isn't a valid address.");

  try {
    const [mint, account] = [await exchangeMint(), await base.getAccountInfo(seatPda(owner))];
    const payer = sponsor().publicKey;
    if (account && !account.owner.equals(PROGRAM_ID)) return refuse("That seat is already on the rollup.", 409);

    if (body?.action === "withdraw") {
      const balance = account ? decodeSeat(account.data).balance : 0;
      if (balance === 0) return refuse("That seat has nothing to withdraw.");
      return Response.json({ transaction: await cosign([ix.withdraw(payer, owner, mint, balance)]) });
    }

    if (body?.action !== "open") return refuse("Unknown action.");
    const session = key(body.session);
    const days = Math.min(Math.max(Number(body.days) || 7, 1), 7);
    if (!session) return refuse("That isn't a valid session key.");
    if ((await base.getBalance(payer)) < RESERVE_LAMPORTS) {
      return refuse("The desk is out of devnet SOL for new seats. Check back soon.", 503);
    }
    const expires = Math.floor(Date.now() / 1_000) + days * 86_400;
    const first = account
      ? ix.renewSession(owner, session, expires)
      : ix.openSeat(payer, owner, mint, session, expires);
    return Response.json({ transaction: await cosign([first, ix.delegateSeat(payer, owner)]) });
  } catch (error) {
    console.error("seat desk", error);
    return refuse("Solana devnet didn't answer. Try again.", 502);
  }
}
