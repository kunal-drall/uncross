import {
  type AccountMeta,
  PublicKey,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import { Buffer } from "buffer";
import type { Params } from "./accounts.ts";
import * as c from "./constants.ts";

const DISCRIMINATORS = {
  cancel_order: [95, 129, 237, 240, 8, 49, 223, 132],
  claim: [62, 198, 214, 193, 213, 159, 108, 210],
  configure: [245, 7, 108, 117, 95, 196, 54, 217],
  delegate_market: [223, 125, 110, 148, 99, 176, 143, 72],
  delegate_seat: [53, 85, 50, 81, 161, 68, 71, 212],
  deposit: [242, 35, 198, 137, 82, 225, 242, 182],
  fund_market: [173, 177, 32, 57, 20, 248, 119, 160],
  exit: [234, 32, 12, 71, 126, 5, 219, 160],
  init_exchange: [191, 109, 156, 31, 0, 83, 194, 56],
  init_market: [33, 253, 15, 116, 89, 25, 127, 236],
  open_seat: [154, 126, 111, 184, 48, 15, 126, 217],
  place_order: [51, 194, 155, 175, 109, 130, 96, 106],
  rebuy: [147, 185, 111, 149, 82, 245, 49, 165],
  renew_session: [247, 4, 156, 37, 60, 16, 86, 19],
  retire_market: [68, 198, 103, 192, 149, 141, 34, 156],
  seal_book: [179, 52, 165, 170, 26, 23, 92, 156],
  seal_seat: [43, 184, 56, 16, 88, 119, 37, 248],
  start_heartbeat: [1, 179, 188, 135, 224, 156, 96, 71],
  sync_seat: [22, 228, 25, 180, 219, 80, 77, 157],
  tick: [92, 79, 44, 8, 101, 80, 63, 15],
  withdraw: [183, 18, 70, 156, 148, 109, 161, 34],
} as const;

const u8 = (n: number) => Buffer.from([n]);
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};
const u64 = (n: number | bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};
const params = (p: Params) =>
  Buffer.concat([
    u64(p.varFloor),
    u64(p.varCeil),
    ...[p.minSlots, p.jitterSlots, p.roundSecs, p.lockSecs, p.restSecs, p.houseMax].map(u32),
    Buffer.from([p.feeBps & 255, p.feeBps >> 8, p.halfSpread, 0, 0, 0, 0, 0]),
  ]);

const ro = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: false });
const rw = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: true });
const signer = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: true, isWritable: false });
const payer = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: true, isWritable: true });

const ix = (name: keyof typeof DISCRIMINATORS, keys: AccountMeta[], ...data: Uint8Array[]) =>
  new TransactionInstruction({
    programId: c.PROGRAM_ID,
    keys,
    data: Buffer.concat([Buffer.from(DISCRIMINATORS[name]), ...data]),
  });

const delegated = (account: PublicKey) => {
  const d = c.delegationPdas(account);
  return [rw(d.buffer), rw(d.record), rw(d.metadata), rw(account)];
};
const access = (account: PublicKey) => [
  rw(c.permissionPda(account)),
  ro(c.PERMISSION_PROGRAM),
  rw(c.EPHEMERAL_VAULT),
  ro(c.MAGIC_PROGRAM),
];
const system = ro(SystemProgram.programId);
const token = ro(c.TOKEN_PROGRAM);
const ata = ro(c.ATA_PROGRAM);

// Setup, on Solana

export const initExchange = (admin: PublicKey, mint: PublicKey, faucet: number) =>
  ix(
    "init_exchange",
    [payer(admin), rw(c.exchangePda()), ro(mint), rw(c.ataFor(mint, c.exchangePda())), token, ata, system],
    u64(faucet),
  );

export const initMarket = (
  admin: PublicKey,
  mint: PublicKey,
  m: { id: number; symbol: string; oracle: PublicKey; params: Params; house: number; reserve: number },
) =>
  ix(
    "init_market",
    [
      payer(admin),
      ro(c.exchangePda()),
      rw(mint),
      rw(c.ataFor(mint, c.exchangePda())),
      rw(c.marketPda(m.id)),
      rw(c.bookPda(m.id)),
      token,
      system,
    ],
    u8(m.id),
    Buffer.concat([Buffer.from(m.symbol), Buffer.alloc(8)]).subarray(0, 8),
    m.oracle.toBuffer(),
    params(m.params),
    u64(m.house),
    u64(m.reserve),
  );

export const delegateMarket = (admin: PublicKey, id: number) =>
  ix(
    "delegate_market",
    [
      payer(admin),
      ro(c.exchangePda()),
      ...delegated(c.marketPda(id)),
      ...delegated(c.bookPda(id)),
      ro(c.PROGRAM_ID),
      ro(c.DELEGATION_PROGRAM),
      system,
    ],
    u8(id),
  );

export const claim = (admin: PublicKey, mint: PublicKey, wallet: PublicKey, id: number, house: number) =>
  ix(
    "claim",
    [
      signer(admin),
      ro(c.exchangePda()),
      rw(c.ataFor(mint, c.exchangePda())),
      rw(wallet),
      rw(c.marketPda(id)),
      rw(c.bookPda(id)),
      token,
    ],
    u64(house),
  );

export const fundMarket = (admin: PublicKey, mint: PublicKey, id: number, house: number, reserve: number) =>
  ix(
    "fund_market",
    [
      signer(admin),
      ro(c.exchangePda()),
      rw(mint),
      rw(c.ataFor(mint, c.exchangePda())),
      rw(c.marketPda(id)),
      rw(c.bookPda(id)),
      token,
    ],
    u64(house),
    u64(reserve),
  );

// Seats, on Solana

export const openSeat = (sponsor: PublicKey, owner: PublicKey, mint: PublicKey, session: PublicKey, expires: number) =>
  ix(
    "open_seat",
    [
      payer(sponsor),
      signer(owner),
      ro(c.exchangePda()),
      rw(mint),
      rw(c.ataFor(mint, c.exchangePda())),
      rw(c.seatPda(owner)),
      token,
      system,
    ],
    session.toBuffer(),
    u64(expires),
  );

export const renewSession = (owner: PublicKey, session: PublicKey, expires: number) =>
  ix("renew_session", [signer(owner), rw(c.seatPda(owner))], session.toBuffer(), u64(expires));

export const delegateSeat = (sponsor: PublicKey, owner: PublicKey) =>
  ix("delegate_seat", [
    payer(sponsor),
    signer(owner),
    ...delegated(c.seatPda(owner)),
    ro(c.PROGRAM_ID),
    ro(c.DELEGATION_PROGRAM),
    system,
  ]);

const money = (name: "deposit" | "withdraw", sponsor: PublicKey, owner: PublicKey, mint: PublicKey, amount: number) =>
  ix(
    name,
    [
      payer(sponsor),
      signer(owner),
      ro(c.exchangePda()),
      ro(mint),
      rw(c.ataFor(mint, c.exchangePda())),
      rw(c.seatPda(owner)),
      rw(c.ataFor(mint, owner)),
      token,
      ata,
      system,
    ],
    u64(amount),
  );
export const deposit = money.bind(null, "deposit");
export const withdraw = money.bind(null, "withdraw");

// Trading, on the rollup

export const sealBook = (id: number) => ix("seal_book", [rw(c.bookPda(id)), ...access(c.bookPda(id))]);

export const sealSeat = (owner: PublicKey) => ix("seal_seat", [rw(c.seatPda(owner)), ...access(c.seatPda(owner))]);

const trade = (who: PublicKey, owner: PublicKey, id: number) => [
  signer(who),
  rw(c.seatPda(owner)),
  rw(c.marketPda(id)),
  rw(c.bookPda(id)),
];

export const placeOrder = (
  who: PublicKey,
  owner: PublicKey,
  id: number,
  order: { side: c.Side; limit: number; qty: number },
) => ix("place_order", trade(who, owner, id), u8(order.side), u8(order.limit), u32(order.qty));

export const cancelOrder = (who: PublicKey, owner: PublicKey, id: number) =>
  ix("cancel_order", trade(who, owner, id));

export const syncSeat = (owner: PublicKey, id: number) =>
  ix("sync_seat", [rw(c.seatPda(owner)), ro(c.marketPda(id)), rw(c.bookPda(id))]);

export const rebuy = (who: PublicKey, owner: PublicKey, id: number) =>
  ix("rebuy", [signer(who), rw(c.seatPda(owner)), rw(c.bookPda(id))]);

export const exit = (who: PublicKey, owner: PublicKey) =>
  ix("exit", [
    payer(who),
    rw(c.seatPda(owner)),
    ...access(c.seatPda(owner)),
    ro(c.MAGIC_PROGRAM),
    rw(c.MAGIC_CONTEXT),
  ]);

export const tick = (id: number, oracle: PublicKey) =>
  ix("tick", [
    rw(c.marketPda(id)),
    rw(c.bookPda(id)),
    ro(oracle),
    rw(c.VRF_QUEUE),
    ro(c.programIdentity()),
    ro(c.VRF_PROGRAM),
    ro(c.SLOT_HASHES),
    system,
  ]);

// Admin, on the rollup

export const startHeartbeat = (admin: PublicKey, id: number, oracle: PublicKey, everySlots: number) =>
  ix(
    "start_heartbeat",
    [
      signer(admin),
      rw(c.marketPda(id)),
      ro(c.bookPda(id)),
      ro(oracle),
      rw(c.crankPda(c.marketPda(id))),
      rw(c.EPHEMERAL_VAULT),
      ro(c.MAGIC_PROGRAM),
      ro(c.HYDRA_PROGRAM),
    ],
    u64(everySlots),
  );

/**
 * Sets off the stored heartbeat by hand. Hydra lets anyone do this and requires the scheduled
 * instruction to follow. A cranker that had dropped the market picks it up again from here.
 */
export const wake = (cranker: PublicKey, id: number, oracle: PublicKey) => [
  new TransactionInstruction({
    programId: c.HYDRA_PROGRAM,
    keys: [rw(c.crankPda(c.marketPda(id))), payer(cranker), ro(SYSVAR_INSTRUCTIONS_PUBKEY)],
    data: Buffer.from([1]),
  }),
  tick(id, oracle),
];

export const configure = (admin: PublicKey, id: number, p: Params, halted: boolean) =>
  ix("configure", [signer(admin), rw(c.marketPda(id))], params(p), u8(halted ? 1 : 0));

export const retireMarket = (admin: PublicKey, id: number) =>
  ix("retire_market", [
    payer(admin),
    rw(c.marketPda(id)),
    rw(c.bookPda(id)),
    ...access(c.bookPda(id)),
    ro(c.MAGIC_PROGRAM),
    rw(c.MAGIC_CONTEXT),
  ]);
