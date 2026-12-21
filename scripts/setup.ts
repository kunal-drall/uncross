/** Brings the exchange and its markets up. Safe to run again: finished steps are skipped. */
import { Keypair, SystemProgram } from "@solana/web3.js";
import { createInitializeMint2Instruction, MINT_SIZE, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { decodeExchange, decodeMarket } from "../app/lib/uncross/accounts.ts";
import * as c from "../app/lib/uncross/constants.ts";
import * as ix from "../app/lib/uncross/instructions.ts";
import { confirm, isDelegated, login, rollup, send, until } from "../app/lib/uncross/rollup.ts";
import { base, FAUCET, key, link, MARKETS, wallet } from "./env.ts";

const admin = key("admin");
const run = async (what: string, ixs: Parameters<typeof send>[1], payer: Keypair, others: Keypair[] = []) => {
  const signature = await send(base, ixs, payer, others);
  await confirm(base, signature);
  console.log(`${what}: ${link("tx", signature)}`);
};

if ((await base.getBalance(admin.publicKey)) < 0.1e9) {
  const fund = SystemProgram.transfer({ fromPubkey: wallet().publicKey, toPubkey: admin.publicKey, lamports: 0.15e9 });
  await run("funded admin", [fund], wallet());
}

if (!(await base.getAccountInfo(c.exchangePda()))) {
  const mint = Keypair.generate();
  const create = SystemProgram.createAccount({
    fromPubkey: admin.publicKey,
    newAccountPubkey: mint.publicKey,
    space: MINT_SIZE,
    lamports: await base.getMinimumBalanceForRentExemption(MINT_SIZE),
    programId: TOKEN_PROGRAM_ID,
  });
  const init = createInitializeMint2Instruction(mint.publicKey, 6, c.exchangePda(), null);
  await run("exchange", [create, init, ix.initExchange(admin.publicKey, mint.publicKey, FAUCET)], admin, [mint]);
}
const { mint } = decodeExchange((await base.getAccountInfo(c.exchangePda()))!.data);
console.log("mint", mint.toBase58());

const { token } = await login(admin);
const tee = rollup(token);
for (const m of MARKETS) {
  const [market, book] = [c.marketPda(m.id), c.bookPda(m.id)];
  if (!(await base.getAccountInfo(market)))
    await run(`${m.symbol} market`, [ix.initMarket(admin.publicKey, mint, m)], admin);
  if (!(await isDelegated(base, market)))
    await run(`${m.symbol} delegated`, [ix.delegateMarket(admin.publicKey, m.id)], admin);

  await until(async () => (await tee.getAccountInfo(market))?.owner.equals(c.PROGRAM_ID));
  if (!(await tee.getAccountInfo(c.permissionPda(book)))) {
    const s = await send(tee, [ix.sealBook(m.id)], admin);
    await confirm(tee, s);
    console.log("book sealed on the rollup:", s);
  }
  if (!(await tee.getAccountInfo(c.crankPda(market)))) {
    const s = await send(tee, [ix.startHeartbeat(admin.publicKey, m.id, m.oracle, 15)], admin);
    await confirm(tee, s);
    console.log("heartbeat started on the rollup:", s);
  } else {
    // The cranker drops a schedule that keeps failing, which it does while a market is away on Solana.
    const cranker = Keypair.generate();
    await send(tee, ix.wake(cranker.publicKey, m.id, m.oracle), cranker).catch(() => {});
  }
  const live = decodeMarket((await tee.getAccountInfo(market))!.data);
  console.log(m.symbol, "phase", live.phase, "round", live.round, "book readable:", !!(await tee.getAccountInfo(book)));
}
