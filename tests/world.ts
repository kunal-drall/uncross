import { Keypair, PublicKey, SystemProgram, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { createInitializeMint2Instruction, MINT_SIZE, TOKEN_PROGRAM_ID, AccountLayout } from "@solana/spl-token";
import { FailedTransactionMetadata, LiteSVM, type TransactionMetadata } from "litesvm";
import { decodeBook, decodeMarket, decodeSeat, type Params } from "../app/lib/uncross/accounts.ts";
import * as c from "../app/lib/uncross/constants.ts";
import * as ix from "../app/lib/uncross/instructions.ts";

export const ORACLE = new PublicKey("ENYwebBThHzmzwPLAQvCucUTsjyfBSZdD9ViXksS4jPu");
export const FAUCET = 1_000 * c.DOLLAR;
export const HOUSE = 50_000 * c.DOLLAR;
export const RESERVE = 5_000 * c.DOLLAR;
export const PARAMS: Params = {
  varFloor: 3_600_000_000,
  varCeil: 1_000_000_000_000,
  minSlots: 200,
  jitterSlots: 200,
  roundSecs: 60,
  lockSecs: 6,
  restSecs: 8,
  houseMax: 4_000,
  feeBps: 100,
  halfSpread: 1,
};

/** The real program binary in a local VM. Delegation is skipped, so both layers' instructions run here. */
export class World {
  svm = new LiteSVM();
  admin = Keypair.generate();
  mint = Keypair.generate();
  ts = 1_797_871_000;
  slot = 1_000;
  price = 5_757_239_031;

  constructor() {
    this.svm.addProgramFromFile(c.PROGRAM_ID, "target/deploy/uncross.so");
    // Anchor only checks that something executable lives there. No test calls it.
    for (const id of [c.VRF_PROGRAM, c.PERMISSION_PROGRAM, c.MAGIC_PROGRAM])
      this.svm.addProgramFromFile(id, "target/deploy/uncross.so");
    this.svm.airdrop(this.admin.publicKey, 1_000_000_000_000n);
    this.clock();
    this.ok(
      [
        SystemProgram.createAccount({
          fromPubkey: this.admin.publicKey,
          newAccountPubkey: this.mint.publicKey,
          space: MINT_SIZE,
          lamports: Number(this.svm.minimumBalanceForRentExemption(BigInt(MINT_SIZE))),
          programId: TOKEN_PROGRAM_ID,
        }),
        createInitializeMint2Instruction(this.mint.publicKey, 6, c.exchangePda(), null),
        ix.initExchange(this.admin.publicKey, this.mint.publicKey, FAUCET),
        ix.initMarket(this.admin.publicKey, this.mint.publicKey, {
          id: 0,
          symbol: "SOL/USD",
          oracle: ORACLE,
          params: PARAMS,
          house: HOUSE,
          reserve: RESERVE,
        }),
      ],
      [this.admin, this.mint],
    );
  }

  /** Stands in for what only the rollup can do: the access list, and the randomness oracle. */
  seal(seed = 7) {
    this.poke(c.bookPda(0), (d) => {
      d.fill(seed, 8 + 64, 8 + 96); // next_seed
      const flags = 8 + 96 + 88 + 8;
      d[flags] = 1; // next_ready
      d[flags + 1] = 1; // vrf_pending, so a tick never calls the oracle here
      d.writeBigInt64LE(BigInt(this.ts + 1_000_000), 8 + 96 + 80); // vrf_since
      d[flags + 2] = 1; // sealed
    });
  }

  sealSeat(owner: PublicKey) {
    this.poke(c.seatPda(owner), (d) => void (d[8 + 64 + 8 + 8 + 8 + 1] = 1));
  }

  poke(key: PublicKey, edit: (d: Buffer) => void) {
    const account = this.svm.getAccount(key)!;
    const data = Buffer.from(account.data);
    edit(data);
    this.svm.setAccount(key, { ...account, data });
  }

  clock(secs = 0, slots = 0) {
    this.ts += secs;
    this.slot += slots;
    const clock = this.svm.getClock();
    clock.unixTimestamp = BigInt(this.ts);
    clock.slot = BigInt(this.slot);
    this.svm.setClock(clock);
    this.oracle();
  }

  oracle(price = this.price, owner = c.ORACLE_PROGRAM) {
    this.price = price;
    const data = Buffer.alloc(144);
    data[40] = 1;
    ORACLE.toBuffer().copy(data, 41);
    data.writeBigInt64LE(BigInt(price), 73);
    data.writeBigInt64LE(BigInt(this.ts), 93);
    data.writeBigInt64LE(1n, 125);
    data.writeBigInt64LE(BigInt(this.ts) * 1000n, 133);
    this.svm.setAccount(ORACLE, { data, owner, lamports: 10_000_000, executable: false, rentEpoch: 0 });
  }

  send(ixs: TransactionInstruction[], signers: Keypair[], payer = this.admin) {
    const tx = new Transaction().add(...ixs);
    tx.recentBlockhash = this.svm.latestBlockhash();
    tx.feePayer = payer.publicKey;
    tx.sign(payer, ...signers.filter((s) => !s.publicKey.equals(payer.publicKey)));
    const result = this.svm.sendTransaction(tx);
    this.svm.expireBlockhash();
    return result;
  }

  ok(ixs: TransactionInstruction[], signers: Keypair[] = []): TransactionMetadata {
    const r = this.send(ixs, signers);
    if (r instanceof FailedTransactionMetadata) throw new Error(`${r.err()}\n${r.meta().logs().join("\n")}`);
    return r;
  }

  /** The Anchor or program error code a transaction fails with. */
  fails(ixs: TransactionInstruction[], signers: Keypair[] = []): number | string {
    const r = this.send(ixs, signers);
    if (!(r instanceof FailedTransactionMetadata)) return "succeeded";
    const err = r.err() as any;
    const inner = typeof err?.err === "function" ? err.err() : undefined;
    return typeof inner?.code === "number" ? inner.code : typeof inner?.code === "function" ? inner.code() : r.toString();
  }

  trader(session?: Keypair) {
    const owner = Keypair.generate();
    this.ok(
      [
        ix.openSeat(
          this.admin.publicKey,
          owner.publicKey,
          this.mint.publicKey,
          (session ?? owner).publicKey,
          this.ts + 86_400,
        ),
      ],
      [owner],
    );
    this.sealSeat(owner.publicKey);
    return owner;
  }

  tick = () => this.ok([ix.tick(0, ORACLE)]);
  order = (owner: Keypair, side: c.Side, limit: number, qty: number, by = owner) =>
    this.ok([ix.placeOrder(by.publicKey, owner.publicKey, 0, { side, limit, qty })], [by]);
  sync = (owner: Keypair) => this.ok([ix.syncSeat(owner.publicKey, 0)]);

  get market() {
    return decodeMarket(this.svm.getAccount(c.marketPda(0))!.data);
  }
  get book() {
    return decodeBook(this.svm.getAccount(c.bookPda(0))!.data);
  }
  seat = (owner: Keypair) => decodeSeat(this.svm.getAccount(c.seatPda(owner.publicKey))!.data);
  tokens = (key: PublicKey) => {
    const a = this.svm.getAccount(key);
    return a ? Number(AccountLayout.decode(a.data).amount) : 0;
  };
  get vault() {
    return this.tokens(c.ataFor(this.mint.publicKey, c.exchangePda()));
  }
}
