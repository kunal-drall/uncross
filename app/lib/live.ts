"use client";

import { Connection, Keypair } from "@solana/web3.js";
import { useSyncExternalStore } from "react";
import { type Clear, decodeMarket, decodeOracle, type Market } from "./uncross/accounts.ts";
import { marketPda, Phase, TEE_URL } from "./uncross/constants.ts";
import { wake } from "./uncross/instructions.ts";
import { send } from "./uncross/rollup.ts";

export type Tick = { ms: number; price: number };
export type Status = "connecting" | "live" | "stale";

/** Ticks kept for the chart: a little more than one round and the rest after it. */
const KEEP_MS = 100_000;
const STALE_MS = 6_000;
/** How late the rollup's own heartbeat may be before this browser steps in. */
const LATE_MS = 3_500;

/**
 * One market, straight from the rollup. The market account is public, so this needs no key and no
 * server of ours: the browser subscribes to the same two accounts the program itself uses.
 */
export class LiveMarket {
  market: Market | null = null;
  ticks: Tick[] = [];
  status: Status = "connecting";
  /** The last batch that traded. The market only keeps the orders of its latest batch. */
  lastCross: { bell: Clear; up: number[]; down: number[] } | null = null;
  slotMs = 10.5;

  private slot = 0;
  private slotSeenAt = 0;
  private slotOrigin: { slot: number; at: number } | null = null;
  /** Smallest gap seen between a price being published and arriving. Corrects the visitor's clock. */
  private clockGap = Infinity;
  /** When this browser last got news: a newer price or a later slot. Old messages don't count. */
  private heardAt = 0;
  private pricedAt = 0;
  private polling = false;
  private changeKey = "";
  private stop: (() => void) | null = null;
  private users = 0;
  private connection: Connection | null = null;
  private marketListeners = new Set<() => void>();
  private priceListeners = new Set<() => void>();
  private bellListeners = new Set<(bell: Clear, market: Market) => void>();
  readonly id: number;

  constructor(id: number) {
    this.id = id;
  }

  /** The rollup's clock, in milliseconds. */
  now = () => Date.now() - (Number.isFinite(this.clockGap) ? this.clockGap : 0);

  slotNow = () => (this.slot ? this.slot + (performance.now() - this.slotSeenAt) / this.slotMs : 0);

  /** When a slot happened or will happen, on the rollup's clock. */
  slotTime = (slot: number) => this.now() + (slot - this.slotNow()) * this.slotMs;

  get price(): Tick | null {
    return this.ticks.at(-1) ?? null;
  }

  onMarket = (f: () => void) => this.listen(this.marketListeners, f);
  onPrice = (f: () => void) => this.listen(this.priceListeners, f);
  onBell = (f: (bell: Clear, market: Market) => void) => this.listen(this.bellListeners, f);

  private listen<T>(set: Set<T>, f: T) {
    set.add(f);
    if (this.users++ === 0) this.start();
    return () => {
      set.delete(f);
      if (--this.users === 0) {
        this.stop?.();
        this.stop = null;
      }
    };
  }

  private start() {
    let cancelled = false;
    let close = () => {};
    const connect = async () => {
      const connection = new Connection(TEE_URL, {
        commitment: "processed",
        wsEndpoint: TEE_URL.replace(/^http/, "ws"),
        disableRetryOnRateLimit: true,
      });
      this.connection = connection;
      const { context, value } = await connection.getAccountInfoAndContext(marketPda(this.id));
      if (cancelled || !value) return;
      const first = decodeMarket(value.data);
      this.slotOrigin = null;
      this.backfill(first);
      this.accept(first, context.slot);
      const subscriptions = [
        connection.onAccountChange(marketPda(this.id), (a, ctx) => this.accept(decodeMarket(a.data), ctx.slot)),
        connection.onAccountChange(first.oracle, (a) => this.acceptPrice(decodeOracle(a.data))),
      ];
      close = () => subscriptions.forEach((s) => void connection.removeAccountChangeListener(s).catch(() => {}));
    };
    const attempt = () => connect().catch(() => {});
    this.heardAt = Date.now();
    void attempt();

    const poll = setInterval(() => {
      if (!document.hidden && Date.now() - this.pricedAt > 1_200) void this.poll();
    }, 500);
    const watchdog = setInterval(() => {
      if (this.isLate() && !document.hidden) void this.ring().catch(() => {});
      const quiet = Date.now() - this.heardAt;
      if (quiet > STALE_MS && !document.hidden) {
        this.setStatus(this.market ? "stale" : "connecting");
        close();
        this.heardAt = Date.now() - STALE_MS / 2;
        void attempt();
      }
    }, 1_500);
    this.stop = () => {
      cancelled = true;
      clearInterval(watchdog);
      clearInterval(poll);
      close();
    };
  }

  /** A plain read of the market and its price, for when the subscription falls behind. */
  private async poll() {
    const connection = this.connection;
    const m = this.market;
    if (this.polling || !connection || !m) return;
    this.polling = true;
    try {
      const { context, value } = await connection.getMultipleAccountsInfoAndContext([marketPda(this.id), m.oracle]);
      if (value[1]) this.acceptPrice(decodeOracle(value[1].data));
      if (value[0]) this.accept(decodeMarket(value[0].data), context.slot);
    } catch {
      // The watchdog reconnects if this keeps failing.
    } finally {
      this.polling = false;
    }
  }

  /** Something was due a while ago and hasn't happened. */
  private isLate(): boolean {
    const m = this.market;
    if (!m || !Number.isFinite(this.clockGap)) return false;
    const now = this.now() - LATE_MS;
    if (m.phase === Phase.Locked) return now > m.closeTs * 1_000;
    if (m.phase === Phase.Idle) return !m.halted && now > m.nextTs * 1_000;
    return now > this.slotTime(m.batchOpenSlot + m.params.minSlots + m.params.jitterSlots) || now > m.lockTs * 1_000;
  }

  /** Anyone may set off an overdue market. It costs nothing, and the program decides what happens. */
  private async ring() {
    if (!this.connection || !this.market) return;
    const cranker = Keypair.generate();
    await send(this.connection, wake(cranker.publicKey, this.id, this.market.oracle), cranker);
  }

  /** Visitors who arrive mid-round still get a line: every recorded bell carries its oracle price. */
  private backfill(m: Market) {
    if (this.ticks.length > 0) return;
    const past = m.tape
      .filter((t) => t.round === m.round)
      .map((t) => ({ ms: t.ts * 1_000 + 500, price: t.oracle }))
      .reverse();
    this.ticks = [{ ms: m.openTs * 1_000, price: m.strike }, ...past];
  }

  private accept(m: Market, slot: number) {
    const at = performance.now();
    if (slot > this.slot) {
      this.heardAt = Date.now();
      this.slot = slot;
      this.slotSeenAt = at;
      if (!this.slotOrigin) this.slotOrigin = { slot, at };
      else if (at - this.slotOrigin.at > 4_000) {
        this.slotMs = (at - this.slotOrigin.at) / (slot - this.slotOrigin.slot);
        if (at - this.slotOrigin.at > 30_000) this.slotOrigin = { slot, at };
      }
    }
    const before = this.market;
    this.setStatus("live");
    const key = [m.round, m.phase, m.serial, m.sealedOrders, m.halted, m.batchOpenSlot].join();
    if (key === this.changeKey) return;
    this.changeKey = key;
    this.market = m;
    const bell = m.tape[0];
    if (bell?.volume > 0 && bell.serial === m.serial) this.lastCross = { bell, up: m.depthUp, down: m.depthDown };
    this.marketListeners.forEach((f) => f());
    if (before && m.serial > before.serial && m.tape[0]) this.bellListeners.forEach((f) => f(m.tape[0], m));
  }

  private acceptPrice(p: Tick) {
    const last = this.ticks.at(-1);
    if (last && p.ms <= last.ms) return;
    this.heardAt = this.pricedAt = Date.now();
    this.clockGap = Math.min(this.clockGap, Date.now() - p.ms);
    this.ticks.push(p);
    if (this.ticks[0].ms < p.ms - KEEP_MS * 1.2) this.ticks = this.ticks.filter((t) => t.ms > p.ms - KEEP_MS);
    this.priceListeners.forEach((f) => f());
  }

  private setStatus(s: Status) {
    if (s === this.status) return;
    this.status = s;
    this.marketListeners.forEach((f) => f());
  }
}

const all = new Map<number, LiveMarket>();
export function liveMarket(id: number): LiveMarket {
  let live = all.get(id);
  if (!live) all.set(id, (live = new LiveMarket(id)));
  return live;
}

export const useMarket = (live: LiveMarket) =>
  useSyncExternalStore(
    live.onMarket,
    () => live.market,
    () => null,
  );

export const useStatus = (live: LiveMarket) =>
  useSyncExternalStore(
    live.onMarket,
    () => live.status,
    () => "connecting" as Status,
  );

export const useOpen = (live: LiveMarket) => {
  const market = useMarket(live);
  return market?.phase === Phase.Open && !market.halted;
};
