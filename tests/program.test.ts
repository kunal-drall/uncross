import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { BorshCoder, type Idl } from "@coral-xyz/anchor";
import { createAssociatedTokenAccountInstruction } from "@solana/spl-token";
import { Keypair, SystemProgram } from "@solana/web3.js";
import * as c from "../app/lib/uncross/constants.ts";
import { fairCents, findCross } from "../app/lib/uncross/engine.ts";
import * as ix from "../app/lib/uncross/instructions.ts";
import { requiredLock, verifyBell } from "../app/lib/uncross/round.ts";
import { FAUCET, HOUSE, ORACLE, PARAMS, RESERVE, World } from "./world.ts";

const Err = { Closed: 6000, Balance: 6005, Full: 6006, NoOrder: 6007, NotAuthorized: 6008, NotSealed: 6009, Open: 6010 };

function ringBell(w: World) {
  w.clock(3, 400);
  w.tick();
}

function finishRound(w: World, price: number) {
  const { closeTs } = w.market;
  w.clock(closeTs - 5 - w.ts, 4_000);
  w.tick();
  assert.equal(w.market.phase, c.Phase.Locked);
  w.oracle(price);
  w.clock(6, 400);
  w.tick();
  assert.equal(w.market.phase, c.Phase.Idle);
}

test("a full round: one price for the batch, change returned, winners paid, every cent accounted for", async () => {
  const w = new World();
  w.seal();
  const session = Keypair.generate();
  const a = w.trader(session);
  const b = w.trader();
  assert.equal(w.vault, HOUSE + RESERVE + 2 * FAUCET);

  w.tick();
  assert.equal(w.market.phase, c.Phase.Open);
  assert.equal(w.market.strike, w.price);

  w.order(a, c.UP, 70, 40, session);
  w.order(b, c.UP, 60, 25);
  assert.equal(w.market.sealedOrders, 2);
  assert.equal(w.seat(a).balance, FAUCET - requiredLock(40, 70, 0, PARAMS.feeBps));

  ringBell(w);
  w.sync(a);
  w.sync(b);
  const [va, vb] = [w.seat(a).views[0], w.seat(b).views[0]];
  assert.equal(va.up, 40);
  assert.equal(vb.up, 25);
  assert.equal(va.fillPrice, vb.fillPrice, "different limits, same price");
  assert.ok(va.fillPrice < 60);
  assert.equal(w.seat(a).balance, FAUCET - va.spent, "the unused part of the limit came straight back");

  finishRound(w, w.price + 1_000_000);
  const h = w.market.history[0];
  assert.equal(h.outcome, c.Outcome.Up);
  for (const bell of w.market.tape.filter((t) => !t.atLock)) assert.ok(await verifyBell(bell, h, PARAMS));

  w.sync(a);
  w.sync(b);
  assert.equal(w.seat(a).balance, FAUCET + w.seat(a).views[0].pnl);
  assert.equal(w.seat(a).openMask, 0);

  // The book's own ledger and the vault agree to the cent.
  const k = w.book;
  const seats = w.seat(a).balance + w.seat(b).balance;
  assert.equal(k.houseCash + k.reserve + k.fees + seats, w.vault);
});

test("a wrong call loses only what was paid, and a dead position frees the seat to leave", () => {
  const w = new World();
  w.seal();
  const a = w.trader();
  w.tick();
  w.order(a, c.DOWN, 65, 10);
  ringBell(w);
  finishRound(w, w.price + 5_000_000);
  w.sync(a);
  const s = w.seat(a);
  assert.ok(s.views[0].pnl < 0);
  assert.equal(s.balance, FAUCET + s.views[0].pnl);
  assert.equal(s.openMask, 0);

  w.ok([ix.withdraw(w.admin.publicKey, a.publicKey, w.mint.publicKey, s.balance)], [a]);
  assert.equal(w.tokens(c.ataFor(w.mint.publicKey, a.publicKey)), s.balance);
  w.ok([ix.deposit(w.admin.publicKey, a.publicKey, w.mint.publicKey, 5 * c.DOLLAR)], [a]);
  assert.equal(w.seat(a).balance, 5 * c.DOLLAR);
});

test("orders can be replaced and cancelled until the bell, never after trading locks", () => {
  const w = new World();
  w.seal();
  const a = w.trader();
  w.tick();
  w.order(a, c.UP, 55, 100);
  w.order(a, c.DOWN, 20, 10);
  assert.equal(w.market.sealedOrders, 1, "a replacement is still one order");
  assert.equal(w.seat(a).balance, FAUCET - requiredLock(10, 20, 0, 100));
  w.ok([ix.cancelOrder(a.publicKey, a.publicKey, 0)], [a]);
  assert.equal(w.seat(a).balance, FAUCET);
  assert.equal(w.market.sealedOrders, 0);
  assert.equal(w.fails([ix.cancelOrder(a.publicKey, a.publicKey, 0)], [a]), Err.NoOrder);

  w.clock(55);
  assert.equal(w.fails([ix.placeOrder(a.publicKey, a.publicKey, 0, { side: 0, limit: 50, qty: 1 })], [a]), Err.Closed);
});

test("nobody can trade, spend or withdraw for someone else", () => {
  const w = new World();
  w.seal();
  const session = Keypair.generate();
  const [a, thief] = [w.trader(session), w.trader()];
  w.tick();
  const order = { side: c.UP, limit: 50, qty: 1 } as const;
  assert.equal(w.fails([ix.placeOrder(thief.publicKey, a.publicKey, 0, order)], [thief]), Err.NotAuthorized);
  w.order(a, c.UP, 50, 5);
  assert.equal(w.fails([ix.cancelOrder(thief.publicKey, a.publicKey, 0)], [thief]), Err.NotAuthorized);

  // A stolen session key can trade until it expires, but can't move money out or outlive its date.
  const steal = ix.withdraw(w.admin.publicKey, a.publicKey, w.mint.publicKey, c.DOLLAR);
  steal.keys[1].pubkey = session.publicKey;
  steal.keys[6].pubkey = c.ataFor(w.mint.publicKey, session.publicKey);
  assert.equal(w.fails([steal], [session]), 2006, "the seat address no longer matches its owner");
  assert.equal(
    w.fails([ix.withdraw(w.admin.publicKey, a.publicKey, w.mint.publicKey, 2 * FAUCET)], [a]),
    Err.Balance,
  );
  w.clock(86_401);
  assert.equal(w.fails([ix.cancelOrder(session.publicKey, a.publicKey, 0)], [session]), Err.NotAuthorized);
  w.ok([ix.cancelOrder(a.publicKey, a.publicKey, 0)], [a]);
});

test("money can't be conjured: over-orders, early refills, forged randomness, fake feeds, admin overreach", () => {
  const w = new World();
  w.seal();
  const a = w.trader();
  w.tick();
  assert.equal(
    w.fails([ix.placeOrder(a.publicKey, a.publicKey, 0, { side: 0, limit: 99, qty: 1_010 })], [a]),
    Err.Balance,
  );
  assert.equal(w.fails([ix.rebuy(a.publicKey, a.publicKey, 0)], [a]), 6014);

  // Only the oracle's own identity may answer a randomness request.
  const forged = ix.tick(0, ORACLE);
  forged.data = Buffer.concat([Buffer.from([126, 48, 169, 131, 23, 71, 234, 41]), Buffer.alloc(40)]);
  forged.keys = [
    { pubkey: a.publicKey, isSigner: true, isWritable: false },
    { pubkey: c.bookPda(0), isSigner: false, isWritable: true },
  ];
  assert.notEqual(w.fails([forged], [a]), "succeeded");

  w.oracle(w.price, SystemProgram.programId);
  assert.equal(w.fails([ix.tick(0, ORACLE)]), 6012, "a feed not owned by the oracle program is refused");
  w.oracle(w.price);

  const other = Keypair.generate();
  w.vm.airdrop(other.publicKey, 10_000_000_000n);
  assert.equal(w.fails([ix.configure(other.publicKey, 0, PARAMS, true)], [other]), Err.NotAuthorized);
  assert.equal(
    w.fails([ix.configure(w.admin.publicKey, 0, { ...PARAMS, halfSpread: 5 }, false)]),
    Err.Open,
    "not even the admin can change the rules of a live round",
  );
  assert.equal(w.fails([ix.retireMarket(w.admin.publicKey, 0)]), Err.Open);
  const wallet = c.ataFor(w.mint.publicKey, c.exchangePda());
  assert.notEqual(w.fails([ix.claim(other.publicKey, w.mint.publicKey, wallet, 0, c.DOLLAR)], [other]), "succeeded");
});

test("the admin can add test money and take only fees and house money, and the books still balance", () => {
  const w = new World();
  w.seal();
  const a = w.trader();
  w.tick();
  w.order(a, c.UP, 70, 40);
  ringBell(w);
  finishRound(w, w.price + 1_000_000);
  w.sync(a);
  const { fees } = w.book;
  assert.ok(fees > 0);
  const { publicKey: admin } = w.admin;
  w.ok([ix.fundMarket(admin, w.mint.publicKey, 0, 10 * c.DOLLAR, 90 * c.DOLLAR)]);
  assert.equal(w.book.reserve, RESERVE + 90 * c.DOLLAR);

  w.ok([createAssociatedTokenAccountInstruction(admin, c.ataFor(w.mint.publicKey, admin), admin, w.mint.publicKey)]);
  const wallet = c.ataFor(w.mint.publicKey, admin);
  const house = w.book.houseCash;
  assert.equal(w.fails([ix.claim(admin, w.mint.publicKey, wallet, 0, house + 1)]), Err.Balance);
  w.ok([ix.claim(admin, w.mint.publicKey, wallet, 0, c.DOLLAR)]);
  assert.equal(w.tokens(wallet), fees + c.DOLLAR);
  const k = w.book;
  assert.equal(k.houseCash + k.reserve + k.fees + w.seat(a).balance, w.vault);
});

test("an unsealed seat or book can't trade", () => {
  const w = new World();
  w.tick();
  assert.equal(w.market.phase, c.Phase.Idle, "no round starts while the book is readable");
  w.seal();
  w.tick();
  const a = w.trader();
  w.poke(c.seatPda(a.publicKey), (d) => void (d[8 + 64 + 24 + 1] = 0));
  assert.equal(
    w.fails([ix.placeOrder(a.publicKey, a.publicKey, 0, { side: 0, limit: 50, qty: 1 })], [a]),
    Err.NotSealed,
  );
});

test("96 traders in one batch fit in a transaction, and number 97 is turned away politely", (t) => {
  const w = new World();
  w.seal();
  const all = Array.from({ length: 97 }, () => w.trader());
  w.tick();
  let most = 0;
  all.slice(0, 96).forEach((k, i) => {
    const m = w.order(k, i % 2 ? c.UP : c.DOWN, 30 + ((i * 7) % 40), 50 + i);
    most = Math.max(most, Number(m.computeUnitsConsumed()));
  });
  const last = all[96];
  assert.equal(
    w.fails([ix.placeOrder(last.publicKey, last.publicKey, 0, { side: 0, limit: 50, qty: 1 })], [last]),
    Err.Full,
  );
  w.clock(3, 400);
  const bell = Number(w.tick().computeUnitsConsumed());
  assert.equal(w.market.tape[0].orders, 96);
  const { closeTs } = w.market;
  w.clock(closeTs - 5 - w.ts, 400);
  const lock = Number(w.tick().computeUnitsConsumed());
  w.clock(6, 400);
  const settle = Number(w.tick().computeUnitsConsumed());
  w.clock(0, 1);
  const idle = Number(w.tick().computeUnitsConsumed());
  t.diagnostic(`compute units: order ${most}, bell ${bell}, lock ${lock}, settle ${settle}, idle tick ${idle}`);
  assert.ok(Math.max(bell, lock, settle) < 1_000_000);
});

test("the hand-written decoders agree with Anchor's", () => {
  const w = new World();
  w.seal();
  const a = w.trader();
  w.tick();
  w.order(a, c.UP, 70, 40);
  ringBell(w);
  w.sync(a);
  const coder = new BorshCoder(JSON.parse(readFileSync("idl/uncross.json", "utf8")) as Idl);
  const plain = (v: any): any =>
    v === null || typeof v !== "object"
      ? typeof v === "boolean"
        ? Number(v)
        : v
      : typeof v.toBase58 === "function"
        ? v.toBase58()
        : v.constructor?.name === "BN"
          ? Number(v.toString())
          : Array.isArray(v) || v instanceof Uint8Array
            ? Array.from(v as any[], plain)
            : Object.fromEntries(
                Object.entries(v)
                  .filter(([k]) => !k.startsWith("_"))
                  .map(([k, x]) => [k.replace(/_([a-z])/g, (_, l) => l.toUpperCase()), plain(x)]),
              );
  const raw = (key: any) => Buffer.from(w.vm.get(key)!.data);
  assert.deepEqual(plain(w.seat(a)), plain(coder.accounts.decode("Seat", raw(c.seatPda(a.publicKey)))));
  assert.deepEqual(plain(w.book), plain(coder.accounts.decode("Book", raw(c.bookPda(0)))));
  const { symbol: _s, tape, history: _h, tapeLen: _t, historyLen: _l, ...theirs } = plain(
    coder.accounts.decode("Market", raw(c.marketPda(0))),
  );
  const { symbol: _s2, tape: ours, history: _h2, ...mine } = plain(w.market);
  assert.deepEqual(mine, theirs);
  assert.deepEqual(ours[0], tape[0]);
});

test("the page's copy of the engine gives the same prices as the program", () => {
  const w = new World();
  w.seal();
  const traders = Array.from({ length: 12 }, () => w.trader());
  w.tick();
  const { strike, closeTs } = w.market;
  let traded = 0;
  for (let bell = 0; bell < 14; bell++) {
    traders.forEach((k, i) => w.order(k, (i + bell) % 2 ? c.UP : c.DOWN, 20 + ((i * 13 + bell * 29) % 65), 1 + i * 3));
    w.oracle(strike + ((bell * 7_919) % 5_000_000) - 2_500_000);
    ringBell(w);
    const m = w.market;
    const clear = m.tape[0];
    const cross = findCross(m.depthUp, m.depthDown, clear.fair);
    assert.equal(clear.fair, fairCents(clear.oracle, strike, w.book.variance, closeTs * 1_000 - w.ts * 1_000));
    assert.equal(clear.price, cross?.price ?? clear.fair);
    assert.equal(clear.volume, cross?.volume ?? 0);
    traded += clear.volume;
    traders.forEach((k) => w.sync(k));
  }
  assert.ok(traded > 0);
});
