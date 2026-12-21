/**
 * Day-to-day operations. Each takes a market number.
 *
 *   node scripts/admin.ts status
 *   node scripts/admin.ts pause 0          no new rounds
 *   node scripts/admin.ts resume 0         apply the parameters in env.ts and reopen
 *   node scripts/admin.ts retire 0         wait for a paused market to empty, then return it to Solana
 *   node scripts/admin.ts wake 0           set off a heartbeat the cranker has given up on
 *   node scripts/admin.ts fund 0 0 1000    add test dollars to a retired market's house and refills
 */
import { Keypair } from "@solana/web3.js";
import { decodeBook, decodeExchange, decodeMarket } from "../app/lib/uncross/accounts.ts";
import { bookPda, DOLLAR, exchangePda, marketPda, Phase, PROGRAM_ID } from "../app/lib/uncross/constants.ts";
import * as ix from "../app/lib/uncross/instructions.ts";
import { confirm, isDelegated, login, rollup, send, until } from "../app/lib/uncross/rollup.ts";
import { base, key, link, MARKETS } from "./env.ts";

const [command = "status", which = "0", ...amounts] = process.argv.slice(2);
const id = Number(which);
const admin = key("admin");
const tee = rollup((await login(admin)).token);

const read = async (n = id) => decodeMarket((await tee.getAccountInfo(marketPda(n)))!.data);
const waitIdle = () => until(async () => (await read()).phase === Phase.Idle, 100);
const act = async (instruction: ReturnType<typeof ix.retireMarket>) => {
  const signature = await send(tee, [instruction], admin);
  await confirm(tee, signature);
  return signature;
};

async function status() {
  for (const m of MARKETS) {
    if (!(await tee.getAccountInfo(marketPda(m.id)))) continue;
    const s = await read(m.id);
    const last = s.tape[0] ? Math.round(Date.now() / 1_000 - s.tape[0].ts) : null;
    console.log(
      `${s.symbol} round ${s.round} phase ${s.phase}${s.halted ? " paused" : ""}, bell ${s.serial} ${last}s ago,`,
      `volume ${s.volume}, fees $${(s.fees / DOLLAR).toFixed(2)}, house $${(s.houseEquity / DOLLAR).toFixed(2)}`,
    );
  }
}

async function configure(halted: boolean) {
  // Rules may only change between rounds, so a pause keeps whatever is on chain right now.
  if (!halted) await waitIdle();
  const params = halted ? (await read()).params : MARKETS[id].params;
  console.log(halted ? "paused" : "resumed", await act(ix.configure(admin.publicKey, id, params, halted)));
}

async function wake() {
  const cranker = Keypair.generate();
  const signature = await send(tee, ix.wake(cranker.publicKey, id, MARKETS[id].oracle), cranker);
  await confirm(tee, signature);
  console.log("woken", signature);
}

async function retire() {
  await waitIdle();
  console.log("retiring", await act(ix.retireMarket(admin.publicKey, id)));
  await until(async () => (await base.getAccountInfo(marketPda(id)))?.owner.equals(PROGRAM_ID), 60);
  const book = decodeBook((await base.getAccountInfo(bookPda(id)))!.data);
  const lines = book.entries.filter((e) => e.seat.toBytes().some((b) => b !== 0)).length;
  const wiped = [...book.seed, ...book.nextSeed].every((b) => b === 0);
  console.log("back on Solana", { sealed: book.sealed, traderLinesLeft: lines, secretsWiped: wiped });
}

async function fund() {
  if (await isDelegated(base, marketPda(id))) throw new Error("Retire the market first");
  const { mint } = decodeExchange((await base.getAccountInfo(exchangePda()))!.data);
  const [house, reserve] = amounts.map((a) => Number(a) * DOLLAR);
  const signature = await send(base, [ix.fundMarket(admin.publicKey, mint, id, house, reserve)], admin);
  await confirm(base, signature);
  console.log("funded", link("tx", signature));
}

const commands: Record<string, () => Promise<void>> = {
  status,
  pause: () => configure(true),
  resume: () => configure(false),
  wake,
  retire,
  fund,
};
if (!commands[command]) throw new Error(`Unknown command: ${command}`);
await commands[command]();
