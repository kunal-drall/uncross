import { Connection, Keypair } from "@solana/web3.js";
import { decodeExchange, decodeMarket, decodeSeat } from "../app/lib/uncross/accounts.ts";
import * as c from "../app/lib/uncross/constants.ts";
import * as ix from "../app/lib/uncross/instructions.ts";
import { confirm, login, rollup, send, until } from "../app/lib/uncross/rollup.ts";
import { base, key, wallet } from "./env.ts";
const owner = key("trader"), session = key("trader-session"), outsider = key("outsider"), sponsor = key("admin");
const { mint } = decodeExchange((await base.getAccountInfo(c.exchangePda()))!.data);
const seat = c.seatPda(owner.publicKey);
let t0 = Date.now(); const lap = (s: string) => { console.log(`${s} +${Date.now() - t0}ms`); t0 = Date.now(); };
if (!(await base.getAccountInfo(seat))) {
  const before = await base.getBalance(sponsor.publicKey);
  const s = await send(base, [ix.openSeat(sponsor.publicKey, owner.publicKey, mint, session.publicKey, Math.floor(Date.now()/1000)+7*86400), ix.delegateSeat(sponsor.publicKey, owner.publicKey)], sponsor, [owner]);
  await confirm(base, s); lap("open+delegate " + s);
  console.log("seat cost SOL", (before - await base.getBalance(sponsor.publicKey)) / 1e9);
}
const tee = rollup((await login(session)).token), out = rollup((await login(outsider)).token), anon = new Connection(c.TEE_URL, "processed"); lap("logins");
await until(async () => (await tee.getAccountInfo(seat))?.owner.equals(c.PROGRAM_ID) || null).catch(()=>console.log("seat not visible to session yet")); lap("seat on rollup");
if (!(await tee.getAccountInfo(c.permissionPda(seat)))) { const s = await send(tee, [ix.sealSeat(owner.publicKey)], session); await confirm(tee, s); lap("sealed " + s); }
const market = async () => decodeMarket((await anon.getAccountInfo(c.marketPda(0)))!.data);
await until(async () => { const m = await market(); return m.phase === 1 && m.lockTs - Date.now()/1000 > 8; }, 90); lap("market open");
const s = await send(tee, [ix.placeOrder(session.publicKey, owner.publicKey, 0, { side: 0, limit: 80, qty: 25 })], session); lap("order sent " + s);
await confirm(tee, s); lap("order confirmed");
const show = async (who: string, conn: Connection) => {
  for (const [n, f] of Object.entries({
    book: () => conn.getAccountInfo(c.bookPda(0)), seat: () => conn.getAccountInfo(seat),
    simulateBook: () => conn.getMultipleAccountsInfo([c.bookPda(0)]),
    tx: () => conn.getTransaction(s, { maxSupportedTransactionVersion: 0, commitment: "confirmed" }),
    status: () => conn.getSignatureStatuses([s]),
    sigsBook: () => conn.getSignaturesForAddress(c.bookPda(0), { limit: 3 }, "confirmed"),
    sigsMarket: () => conn.getSignaturesForAddress(c.marketPda(0), { limit: 3 }, "confirmed"),
    program: () => conn.getProgramAccounts(c.PROGRAM_ID, { dataSlice: { offset: 0, length: 0 } }),
  })) {
    try { const r: any = await (f as any)(); console.log(who, n, "->", JSON.stringify(r, (k, v) => (k === "data" && v?.length > 100 ? `[${v.length} bytes]` : v))?.slice(0, 700)); }
    catch (e: any) { console.log(who, n, "-> ERROR", String(e.message).slice(0, 200)); }
  }
};
await show("anon", anon); await show("outsider", out); await show("trader", tee);
const { serial } = await market();
await until(async () => (await market()).serial > serial, 20); lap("bell rang");
await confirm(tee, await send(tee, [ix.syncSeat(owner.publicKey, 0)], session));
console.log(decodeSeat((await tee.getAccountInfo(seat))!.data).views[0]);
const m = await market(); console.log(m.tape[0], m.phase, m.round);
