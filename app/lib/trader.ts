"use client";

import { ComputeBudgetProgram, Connection, Keypair, PublicKey, Transaction } from "@solana/web3.js";
import bs58 from "bs58";
import { Buffer } from "buffer";
import { useSyncExternalStore } from "react";
import { decodeSeat, type Seat } from "./uncross/accounts.ts";
import { DELEGATION_PROGRAM, explain, PROGRAM_ID, permissionPda, seatPda, type Side } from "./uncross/constants.ts";
import * as ix from "./uncross/instructions.ts";
import { confirm, login, rollup, send, until } from "./uncross/rollup.ts";
import type { Wallet } from "./wallet.ts";

export const BASE_RPC = "https://rpc.magicblock.app/devnet";
const STORE = "uncross.seat.v1";
const SESSION_DAYS = 7;

export type Stage = "none" | "restoring" | "opening" | "sealing" | "ready" | "leaving" | "left";
export type TraderState = {
  stage: Stage;
  owner: string | null;
  seat: Seat | null;
  error: string | null;
  /** The most recent order this browser sent, for the "try to read it" test. */
  lastOrder: string | null;
};
type Saved = { owner: string; session: string; own: boolean };

/**
 * A seat at the exchange. The browser makes its own session key, which can trade but can't withdraw.
 * Guests own their seat with that same browser key; wallet users keep ownership in their wallet.
 */
export class Trader {
  state: TraderState = { stage: "none", owner: null, seat: null, error: null, lastOrder: null };
  private listeners = new Set<() => void>();
  private base = new Connection(BASE_RPC, "confirmed");
  private tee: Connection | null = null;
  private session: Keypair | null = null;
  private owner: PublicKey | null = null;
  private wallet: Wallet | null = null;
  private hash = { value: "", at: 0 };
  private unsubscribe = () => {};
  /** The seat's account is on Solana, not on the rollup. */
  private home = false;
  private loggingIn: ReturnType<typeof login> | null = null;
  private sends = 0;

  subscribe = (f: () => void) => {
    this.listeners.add(f);
    return () => void this.listeners.delete(f);
  };
  get = () => this.state;

  /** The rollup as this trader sees it, and the key that proves who is asking. */
  get connection() {
    return this.tee;
  }
  get seatAddress() {
    return this.owner && seatPda(this.owner);
  }
  /** Whether this browser can sign as the owner, which withdrawing needs. */
  get ownsKey() {
    return !!this.session && !!this.owner && this.session.publicKey.equals(this.owner);
  }

  private set(patch: Partial<TraderState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((f) => f());
  }

  restore = async () => {
    if (this.state.stage !== "none") return;
    const saved = read();
    if (!saved) return;
    this.session = Keypair.fromSecretKey(bs58.decode(saved.session));
    this.owner = new PublicKey(saved.owner);
    this.set({ stage: "restoring", owner: saved.owner, error: null });
    try {
      const account = await this.base.getAccountInfo(seatPda(this.owner));
      if (!account) {
        localStorage.removeItem(STORE);
        return this.set({ stage: "none", owner: null });
      }
      if (account.owner.equals(DELEGATION_PROGRAM)) await this.enter();
      else this.set({ stage: "left", seat: decodeSeat(account.data) });
    } catch (e) {
      this.set({ stage: "none", error: explain(e) });
    }
  };

  /** Opens a seat, sponsored, and moves it into the enclave. */
  open = async (wallet?: Wallet) => {
    this.set({ stage: "opening", error: null });
    try {
      const saved = read();
      this.wallet = wallet ?? null;
      this.session = saved && !wallet ? Keypair.fromSecretKey(bs58.decode(saved.session)) : Keypair.generate();
      this.owner = wallet ? wallet.publicKey : this.session.publicKey;
      this.set({ owner: this.owner.toBase58() });
      // The enclave login doesn't depend on Solana, so both happen at once.
      this.loggingIn = login(this.session);
      this.loggingIn.catch(() => {});
      const existing = await this.base.getAccountInfo(seatPda(this.owner));
      if (!existing?.owner.equals(DELEGATION_PROGRAM)) {
        await this.sponsored("open", { session: this.session.publicKey.toBase58(), days: SESSION_DAYS });
      }
      write({ owner: this.owner.toBase58(), session: bs58.encode(this.session.secretKey), own: !wallet });
      await this.enter();
    } catch (e) {
      this.set({ stage: this.state.seat ? "left" : "none", error: explain(e) });
    }
  };

  /** Logs in to the enclave, seals the seat if it isn't yet, and starts listening to it. */
  private async enter() {
    const [session, seat] = [this.session!, seatPda(this.owner!)];
    this.home = false;
    this.set({ stage: this.state.stage === "restoring" ? "restoring" : "sealing" });
    const { token } = await (this.loggingIn ?? login(session)).catch(() => login(session));
    this.loggingIn = null;
    const tee = (this.tee = rollup(token));
    await until(async () => (await tee.getAccountInfo(seat))?.owner.equals(PROGRAM_ID));
    if (!(await tee.getAccountInfo(permissionPda(seat)))) {
      await confirm(tee, await send(tee, [ix.sealSeat(this.owner!)], session));
    }
    const id = tee.onAccountChange(seat, (a) => this.accept(a.data));
    this.unsubscribe = () => void tee.removeAccountChangeListener(id).catch(() => {});
    await this.refresh();
    this.set({ stage: "ready", error: null });
    void this.freshHash();
  }

  private accept(data: Uint8Array) {
    // While leaving, the account briefly belongs to another program.
    if (data.length > 200) this.set({ seat: decodeSeat(data) });
  }

  refresh = async () => {
    const account = await this.tee?.getAccountInfo(this.seatAddress!);
    if (account) this.accept(account.data);
  };

  /** Rollup blockhashes last about a minute, so one is kept warm and an order needs a single trip. */
  private freshHash = async () => {
    if (Date.now() - this.hash.at > 20_000 && this.tee) {
      const { blockhash } = await this.tee.getLatestBlockhash("processed");
      this.hash = { value: blockhash, at: Date.now() };
    }
    return this.hash.value;
  };
  keepWarm = () => void this.freshHash().catch(() => {});

  private async act(instruction: ReturnType<typeof ix.placeOrder>) {
    if (!this.tee || !this.session) throw new Error("Open a seat first");
    const started = performance.now();
    // Two identical transactions share a signature and the second is refused, so each one differs.
    const unique = ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 + (this.sends++ % 100_000) });
    const signature = await send(this.tee, [unique, instruction], this.session, [], await this.freshHash());
    return { signature, ms: Math.round(performance.now() - started) };
  }

  place = async (market: number, order: { side: Side; limit: number; qty: number }) => {
    const sent = await this.act(ix.placeOrder(this.session!.publicKey, this.owner!, market, order));
    this.set({ lastOrder: sent.signature });
    return sent;
  };
  cancel = (market: number) => this.act(ix.cancelOrder(this.session!.publicKey, this.owner!, market));
  sync = (market: number) => this.act(ix.syncSeat(this.owner!, market));
  rebuy = (market: number) => this.act(ix.rebuy(this.session!.publicKey, this.owner!, market));

  /** Returns the seat to Solana, then pays its whole balance into the owner's own token account. */
  leave = async () => {
    if (!this.tee || !this.session || !this.owner) return;
    this.set({ stage: "leaving", error: null });
    try {
      const { balance } = this.state.seat!;
      this.unsubscribe();
      await send(this.tee, [ix.exit(this.session.publicKey, this.owner)], this.session);
      const back = await until(async () => {
        const account = await this.base.getAccountInfo(seatPda(this.owner!));
        return account?.owner.equals(PROGRAM_ID) ? account : null;
      }, 60);
      this.home = true;
      this.set({ seat: decodeSeat(back.data) });
      if (balance > 0) await this.payOut();
      this.set({ stage: "left" });
    } catch (e) {
      if (!this.home) await this.enter().catch(() => {});
      this.set({ stage: this.home ? "left" : "ready", error: explain(e) });
    }
  };

  /** Moves whatever is in the seat on Solana into the owner's own token account. */
  private async payOut() {
    await this.sponsored("withdraw", {});
    const paid = await this.base.getAccountInfo(seatPda(this.owner!));
    this.set({ seat: decodeSeat(paid!.data) });
  }
  withdraw = async () => {
    this.set({ stage: "leaving", error: null });
    await this.payOut().catch((e) => this.set({ error: explain(e) }));
    this.set({ stage: "left" });
  };

  /** Our server pays the network fee and co-signs. It can't change what the owner signs. */
  private async sponsored(action: "open" | "withdraw", extra: Record<string, unknown>) {
    const response = await fetch("/api/seat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, owner: this.owner!.toBase58(), ...extra }),
    });
    const body = (await response.json().catch(() => ({}))) as { transaction?: string; error?: string };
    if (!body.transaction) throw new Notice(body.error ?? "The seat desk didn't answer. Try again.");
    let tx = Transaction.from(Buffer.from(body.transaction, "base64"));
    if (this.ownsKey) tx.partialSign(this.session!);
    else {
      if (!this.wallet) throw new Notice("Connect the wallet that owns this seat, then try again.");
      tx = await this.wallet.sign(tx);
    }
    const signature = await this.base.sendRawTransaction(tx.serialize());
    await confirm(this.base, signature);
    return signature;
  }
}

/** An error whose message is already written for the person reading it. */
export class Notice extends Error {}

function read(): Saved | null {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) ?? "null") as Saved | null;
    return saved?.owner && saved.session ? saved : null;
  } catch {
    return null;
  }
}
const write = (s: Saved) => localStorage.setItem(STORE, JSON.stringify(s));

export const trader = new Trader();
const empty = trader.state;
export const useTrader = () => useSyncExternalStore(trader.subscribe, trader.get, () => empty);
