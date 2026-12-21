import { PublicKey, type Transaction } from "@solana/web3.js";
import { address, blockhash, getTransactionDecoder, lamports, type Address } from "@solana/kit";
import { LiteSVM } from "litesvm";

export type Account = { data: Uint8Array; owner: PublicKey; lamports: bigint };

/** LiteSVM speaks @solana/kit; the rest of this project speaks web3.js. This is the whole gap. */
export class Vm {
  private svm = new LiteSVM();
  private at = (k: PublicKey): Address => address(k.toBase58());

  addProgram = (id: PublicKey, path: string) => this.svm.addProgramFromFile(this.at(id), path);
  airdrop = (to: PublicKey, amount: bigint) => void this.svm.airdrop(this.at(to), lamports(amount));
  rent = (bytes: number) => this.svm.minimumBalanceForRentExemption(BigInt(bytes));

  get(key: PublicKey): Account | undefined {
    const a = this.svm.getAccount(this.at(key));
    if (!a.exists) return undefined;
    return { data: Uint8Array.from(a.data), owner: new PublicKey(a.programAddress), lamports: a.lamports };
  }

  set(key: PublicKey, a: Account) {
    this.svm.setAccount({
      address: this.at(key),
      data: a.data,
      programAddress: this.at(a.owner),
      lamports: lamports(a.lamports),
      executable: false,
      space: BigInt(a.data.length),
    });
  }

  setClock(unixTimestamp: number, slot: number) {
    const clock = this.svm.getClock();
    clock.unixTimestamp = BigInt(unixTimestamp);
    clock.slot = BigInt(slot);
    this.svm.setClock(clock);
  }

  blockhash = (): string => this.svm.latestBlockhash() as ReturnType<typeof blockhash>;

  send(tx: Transaction) {
    const result = this.svm.sendTransaction(getTransactionDecoder().decode(tx.serialize()));
    this.svm.expireBlockhash();
    return result;
  }
}
