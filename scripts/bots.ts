/**
 * Six practice traders, so a visitor who arrives alone still sees full batches.
 *
 * They are ours and the site says so. They use the same instructions as everyone else, see only
 * public prices, and trade test money. They also set off a market whose heartbeat has stopped.
 *
 *   node scripts/bots.ts open     open and fund the seats once (needs .keys/admin.json)
 *   node scripts/bots.ts          trade until stopped (needs only BOT_SEED)
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { ComputeBudgetProgram, type Connection, Keypair } from "@solana/web3.js";
import { decodeExchange, decodeMarket, decodeOracle, decodeSeat, type Market, type Seat } from "../app/lib/uncross/accounts.ts";
import * as c from "../app/lib/uncross/constants.ts";
import { fairCents } from "../app/lib/uncross/engine.ts";
import * as ix from "../app/lib/uncross/instructions.ts";
import { confirm, isDelegated, login, rollup, send, until } from "../app/lib/uncross/rollup.ts";
import { base, key, MARKETS } from "./env.ts";

if (existsSync(".keys/bots.env")) process.loadEnvFile(".keys/bots.env");
const secret = process.env.BOT_SEED;
if (!secret) throw new Error("BOT_SEED is not set");

/** How each one thinks. `trend` leans with the last few seconds, negative leans against them. */
const STYLES = [
  { trend: 0.7, noise: 4, size: 60 },
  { trend: 0.4, noise: 7, size: 35 },
  { trend: -0.5, noise: 5, size: 50 },
  { trend: -0.3, noise: 8, size: 25 },
  { trend: 0, noise: 6, size: 80 },
  { trend: 0, noise: 11, size: 20 },
];
/** How often a bot joins a batch, by market. */
const APPETITE = [0.5, 0.3, 0.3];

const bots = STYLES.map((style, i) => ({
  ...style,
  key: Keypair.fromSeed(createHash("sha256").update(`uncross bot ${i} ${secret}`).digest()),
  seat: null as Seat | null,
  tee: null as Connection | null,
  busy: false,
}));
type Bot = (typeof bots)[number];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(v)));
const between = (lo: number, hi: number) => lo + Math.random() * (hi - lo);
const bell = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());

/** The network drops a request now and then. That shouldn't stop six traders. */
async function patiently<T>(job: () => Promise<T>, tries = 5): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await job();
    } catch (e) {
      if (i === tries) throw e;
      await sleep(1_000 * i);
    }
  }
}

async function openSeats() {
  const admin = key("admin");
  const { mint } = decodeExchange((await base.getAccountInfo(c.exchangePda()))!.data);
  for (const { key: bot } of bots) {
    const seat = c.seatPda(bot.publicKey);
    if (!(await base.getAccountInfo(seat))) {
      const expires = Math.floor(Date.now() / 1_000) + 6 * 24 * 3_600;
      const open = [
        ix.openSeat(admin.publicKey, bot.publicKey, mint, bot.publicKey, expires),
        ix.delegateSeat(admin.publicKey, bot.publicKey),
      ];
      await confirm(base, await send(base, open, admin, [bot]));
    }
    if (!(await isDelegated(base, seat))) throw new Error("A bot's seat is on Solana. Delegate it first");
    const tee = rollup((await login(bot)).token);
    await until(async () => (await tee.getAccountInfo(seat))?.owner.equals(c.PROGRAM_ID));
    if (!(await tee.getAccountInfo(c.permissionPda(seat)))) {
      await confirm(tee, await send(tee, [ix.sealSeat(bot.publicKey)], bot));
    }
    console.log("seated", bot.publicKey.toBase58());
  }
}

async function trade() {
  const live = MARKETS.map((m) => ({ ...m, market: null as Market | null, prices: [] as { ms: number; price: number }[] }));
  let hash = { value: "", at: 0 };
  let heard = Date.now();
  let sends = 0;

  const signIn = async (bot: Bot) => {
    bot.tee = rollup((await login(bot.key)).token);
    bot.seat = decodeSeat((await bot.tee.getAccountInfo(c.seatPda(bot.key.publicKey)))!.data);
  };
  for (const bot of bots) await patiently(() => signIn(bot));
  const tee = bots[0].tee!;

  const act = async (bot: Bot, ixs: Parameters<typeof send>[1]) => {
    if (Date.now() - hash.at > 20_000) hash = { value: (await tee.getLatestBlockhash("processed")).blockhash, at: Date.now() };
    const unique = ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 + (sends++ % 100_000) });
    return send(bot.tee!, [unique, ...ixs], bot.key, [], hash.value);
  };

  /** Collects winnings, and takes a refill when broke and holding nothing. */
  const settle = async (bot: Bot) => {
    const mine = live.filter((m) => bot.seat!.openMask & (1 << m.id));
    if (mine.length > 0) await act(bot, mine.map((m) => ix.syncSeat(bot.key.publicKey, m.id)));
    await sleep(400);
    bot.seat = decodeSeat((await bot.tee!.getAccountInfo(c.seatPda(bot.key.publicKey)))!.data);
    if (bot.seat.openMask === 0 && bot.seat.balance < 25 * c.DOLLAR) {
      await act(bot, [ix.rebuy(bot.key.publicKey, bot.key.publicKey, 0)]);
    }
  };

  const order = async (bot: Bot, at: (typeof live)[number]) => {
    const [m, now] = [at.market!, at.prices.at(-1)];
    if (!now || Date.now() - now.ms > 5_000) return;
    const left = m.closeTs * 1_000 - now.ms;
    const fair = fairCents(now.price, m.strike, m.params.varFloor * 1.3, left);
    const then = at.prices.find((p) => p.ms > now.ms - 4_000)!;
    const drift = fair - fairCents(then.price, m.strike, m.params.varFloor * 1.3, left);
    const belief = clamp(fair + drift * bot.trend + bell() * bot.noise, 2, 98);

    // Buy the side that looks cheap, but often just take a view. A near-certain round isn't worth it.
    if (fair <= 3 || fair >= 97) return;
    const up = Math.random() < clamp(50 + (belief - fair) * 5, 15, 85) / 100;
    const limit = clamp((up ? belief : 100 - belief) + between(-4, 2), 1, 99);
    const affordable = Math.floor(bot.seat!.balance / (limit * c.CENT * 1.02) / 3);
    const qty = Math.min(clamp(bot.size * between(0.4, 1.6), 1, 200), affordable);
    if (qty < 1) return;
    await act(bot, [ix.placeOrder(bot.key.publicKey, bot.key.publicKey, at.id, { side: up ? c.UP : c.DOWN, limit, qty })]);
  };

  const run = (bot: Bot, job: () => Promise<unknown>) => {
    if (bot.busy) return;
    bot.busy = true;
    job()
      .catch((e: Error) => console.log(e.message.replaceAll("\n", " ").slice(0, 200)))
      .finally(() => void (bot.busy = false));
  };

  for (const at of live) {
    const accept = (m: Market) => {
      const before = at.market;
      at.market = m;
      if (!before) return;
      if (m.phase === c.Phase.Idle && before.phase !== c.Phase.Idle) {
        for (const bot of bots) if (bot.seat!.openMask || Math.random() < 0.3) setTimeout(() => run(bot, () => settle(bot)), between(300, 2_500));
      }
      if (m.phase === c.Phase.Open && (m.serial !== before.serial || before.phase !== c.Phase.Open)) {
        for (const bot of bots) {
          if (Math.random() > APPETITE[at.id]) continue;
          setTimeout(() => at.market!.serial === m.serial && run(bot, () => order(bot, at)), between(150, 1_600));
        }
      }
    };
    const first = await patiently(() => tee.getAccountInfo(c.marketPda(at.id)));
    if (!first) continue;
    accept(decodeMarket(first.data));
    tee.onAccountChange(c.marketPda(at.id), (a) => accept(decodeMarket(a.data)));
    tee.onAccountChange(at.oracle, (a) => {
      heard = Date.now();
      const { ms, price } = decodeOracle(a.data);
      if (ms - (at.prices.at(-1)?.ms ?? 0) < 200) return;
      at.prices.push({ ms, price });
      if (at.prices.length > 60) at.prices.shift();
    });
  }

  // Whatever runs this restarts it, which is the simplest cure for old logins and for dead sockets.
  const started = Date.now();
  const changes = live.map(() => ({ serial: -1, phase: -1, at: Date.now() }));
  setInterval(async () => {
    if (Date.now() - heard > 20_000 || Date.now() - started > 40 * 60_000) {
      console.log(Date.now() - heard > 20_000 ? "no prices for 20 seconds, restarting" : "restarting to renew logins");
      process.exit(1);
    }
    for (const [i, at] of live.entries()) {
      const m = at.market;
      if (!m) continue;
      if (m.serial !== changes[i].serial || m.phase !== changes[i].phase) changes[i] = { serial: m.serial, phase: m.phase, at: Date.now() };
      else if (!m.halted && Date.now() - changes[i].at > 15_000) {
        changes[i].at = Date.now();
        const cranker = Keypair.generate();
        await send(tee, ix.wake(cranker.publicKey, at.id, at.oracle), cranker)
          .then((s) => console.log("woke", at.symbol, s))
          .catch((e: Error) => console.log("could not wake", at.symbol, e.message.slice(0, 100)));
      }
    }
  }, 5_000);
  setInterval(() => {
    const worth = bots.map((b) => (b.seat!.balance / c.DOLLAR).toFixed(0)).join(" ");
    console.log(live.map((l) => `${l.symbol} ${l.market?.round}`).join(", "), "sent", sends, "free cash", worth);
  }, 60_000);
  console.log("trading", bots.map((b) => b.key.publicKey.toBase58().slice(0, 6)).join(" "));
}

await (process.argv[2] === "open" ? openSeats() : trade());
