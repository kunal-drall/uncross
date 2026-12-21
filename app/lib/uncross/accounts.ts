import { PublicKey } from "@solana/web3.js";

/** Reads a fixed layout front to back. Values that fit are plain numbers; money never exceeds 2^53. */
class Reader {
  private at = 8; // past the account's discriminator
  private data: Uint8Array;
  private view: DataView;
  constructor(data: Uint8Array) {
    this.data = data;
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }
  u8 = () => this.view.getUint8(this.at++);
  bool = () => this.u8() === 1;
  u16 = () => this.view.getUint16((this.at += 2) - 2, true);
  u32 = () => this.view.getUint32((this.at += 4) - 4, true);
  u64 = () => Number(this.view.getBigUint64((this.at += 8) - 8, true));
  i64 = () => Number(this.view.getBigInt64((this.at += 8) - 8, true));
  bytes = (n: number) => this.data.slice(this.at, (this.at += n));
  key = () => new PublicKey(this.bytes(32));
  skip = (n: number) => void (this.at += n);
  list = <T>(n: number, read: () => T) => Array.from({ length: n }, read);
}

export const TAPE = 64;
export const HISTORY = 24;
export const MAX_MARKETS = 3;
export const MAX_ENTRIES = 96;

export type Params = ReturnType<typeof readParams>;
export type Clear = ReturnType<typeof readClear>;
export type Round = ReturnType<typeof readRound>;
export type Market = ReturnType<typeof decodeMarket>;
export type SeatView = ReturnType<typeof readView>;
export type Seat = ReturnType<typeof decodeSeat>;
export type Book = ReturnType<typeof decodeBook>;

function readParams(r: Reader) {
  const p = {
    varFloor: r.u64(),
    varCeil: r.u64(),
    minSlots: r.u32(),
    jitterSlots: r.u32(),
    roundSecs: r.u32(),
    lockSecs: r.u32(),
    restSecs: r.u32(),
    houseMax: r.u32(),
    feeBps: r.u16(),
    halfSpread: r.u8(),
  };
  r.skip(5);
  return p;
}

function readClear(r: Reader) {
  const c = {
    openSlot: r.u64(),
    bellSlot: r.u64(),
    clearSlot: r.u64(),
    ts: r.i64(),
    oracle: r.i64(),
    round: r.u32(),
    serial: r.u32(),
    volume: r.u32(),
    batch: r.u16(),
    orders: r.u16(),
    price: r.u8(),
    fair: r.u8(),
    atLock: r.bool(),
  };
  r.skip(5);
  return c;
}

function readRound(r: Reader) {
  const h = {
    seed: r.bytes(32),
    strike: r.i64(),
    close: r.i64(),
    closeTs: r.i64(),
    round: r.u32(),
    volume: r.u32(),
    batches: r.u16(),
    outcome: r.u8(),
    lastPrice: r.u8(),
  };
  r.skip(4);
  return h;
}

/** A ring buffer, newest first. */
function newestFirst<T>(ring: T[], written: number): T[] {
  const n = Math.min(written, ring.length);
  return Array.from({ length: n }, (_, i) => ring[(written - 1 - i) % ring.length]);
}

export function decodeMarket(data: Uint8Array) {
  const r = new Reader(data);
  const head = {
    admin: r.key(),
    book: r.key(),
    oracle: r.key(),
    symbol: new TextDecoder().decode(r.bytes(8)).replace(/\0+$/, ""),
    params: readParams(r),
    openTs: r.i64(),
    lockTs: r.i64(),
    closeTs: r.i64(),
    nextTs: r.i64(),
    strike: r.i64(),
    batchOpenSlot: r.u64(),
    volume: r.u64(),
    fees: r.u64(),
    houseEquity: r.u64(),
    round: r.u32(),
    serial: r.u32(),
    roundVolume: r.u32(),
    openInterest: r.u32(),
    sealedOrders: r.u32(),
    batch: r.u16(),
  };
  const tapeLen = r.u16();
  const historyLen = r.u16();
  const tail = { phase: r.u8(), lastPrice: r.u8(), id: r.u8(), bump: r.u8(), halted: r.bool() };
  r.skip(1);
  const tape = newestFirst(r.list(TAPE, () => readClear(r)), tapeLen);
  const history = newestFirst(r.list(HISTORY, () => readRound(r)), historyLen);
  const depthUp = r.list(100, r.u32);
  const depthDown = r.list(100, r.u32);
  return { ...head, ...tail, tape, history, depthUp, depthDown };
}

function readView(r: Reader) {
  return {
    spent: r.i64(),
    pnl: r.i64(),
    pnlRound: r.u32(),
    up: r.u32(),
    down: r.u32(),
    orderQty: r.u32(),
    orderLimit: r.u8(),
    orderSide: r.u8(),
    fillSide: r.u8(),
    fillPrice: r.u8(),
    fillLimit: r.u8(),
    fillQty: r.u32(),
    fillAsked: r.u32(),
    fillSerial: r.u32(),
  };
}

export function decodeSeat(data: Uint8Array) {
  const r = new Reader(data);
  return {
    owner: r.key(),
    session: r.key(),
    sessionExpires: r.i64(),
    balance: r.u64(),
    deposited: r.u64(),
    openMask: r.u8(),
    sealed: r.bool(),
    bump: r.u8(),
    views: r.list(MAX_MARKETS, () => readView(r)),
  };
}

export function decodeExchange(data: Uint8Array) {
  const r = new Reader(data);
  return { admin: r.key(), mint: r.key(), vault: r.key(), faucet: r.u64(), bump: r.u8() };
}

/** Only useful in tests and on a retired market. On the rollup nobody can fetch these bytes. */
export function decodeBook(data: Uint8Array) {
  const r = new Reader(data);
  const head = {
    market: r.key(),
    seed: r.bytes(32),
    nextSeed: r.bytes(32),
    bellSlot: r.u64(),
    houseCash: r.u64(),
    reserve: r.u64(),
    fees: r.u64(),
    totalIn: r.u64(),
    totalOut: r.u64(),
    variance: r.u64(),
    sample: r.i64(),
    sampleMs: r.i64(),
    vrfNonce: r.u64(),
    vrfSince: r.i64(),
    houseUp: r.u32(),
    houseDown: r.u32(),
    nextReady: r.bool(),
    vrfPending: r.bool(),
    sealed: r.bool(),
    id: r.u8(),
    bump: r.u8(),
  };
  r.skip(3);
  const entries = r.list(MAX_ENTRIES, () => {
    const e = {
      seat: r.key(),
      credit: r.u64(),
      lock: r.u64(),
      spent: r.i64(),
      pnl: r.i64(),
      pnlRound: r.u32(),
      up: r.u32(),
      down: r.u32(),
      orderQty: r.u32(),
      fillQty: r.u32(),
      fillAsked: r.u32(),
      fillSerial: r.u32(),
      orderLimit: r.u8(),
      orderSide: r.u8(),
      fillSide: r.u8(),
      fillPrice: r.u8(),
      fillLimit: r.u8(),
    };
    r.skip(7);
    return e;
  });
  return { ...head, entries };
}

/** The live price, as MagicBlock republishes Pyth Lazer on the rollup. */
export function decodeOracle(data: Uint8Array) {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return { price: Number(v.getBigInt64(73, true)), ms: Number(v.getBigInt64(133, true)) };
}
