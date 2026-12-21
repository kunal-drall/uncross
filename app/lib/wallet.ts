"use client";

import { PublicKey, Transaction } from "@solana/web3.js";

export type Wallet = { name: string; publicKey: PublicKey; sign: (tx: Transaction) => Promise<Transaction> };
export type WalletOption = { name: string; icon: string; connect: () => Promise<Wallet> };

type Account = { address: string; publicKey: Uint8Array; chains: readonly string[] };
type Standard = {
  name: string;
  icon: string;
  chains: readonly string[];
  features: Record<string, any>;
};

/** Finds installed wallets through the Wallet Standard, which every major Solana wallet supports. */
export function findWallets(changed: (found: WalletOption[]) => void): () => void {
  const found: WalletOption[] = [];
  const register = (...wallets: Standard[]) => {
    for (const w of wallets) {
      const solana = w.chains.some((c) => c.startsWith("solana:"));
      if (solana && w.features["standard:connect"] && w.features["solana:signTransaction"]) {
        found.push({ name: w.name, icon: w.icon, connect: () => connect(w) });
      }
    }
    changed([...found]);
    return () => {};
  };
  const api = Object.freeze({ register });
  const onRegister = (e: Event) => (e as CustomEvent<(a: typeof api) => void>).detail(api);
  window.addEventListener("wallet-standard:register-wallet", onRegister);
  window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: api }));
  return () => window.removeEventListener("wallet-standard:register-wallet", onRegister);
}

async function connect(w: Standard): Promise<Wallet> {
  const { accounts } = (await w.features["standard:connect"].connect()) as { accounts: Account[] };
  const account = accounts[0];
  if (!account) throw new Error("The wallet shared no account");
  return {
    name: w.name,
    publicKey: new PublicKey(account.publicKey),
    sign: async (tx) => {
      const [{ signedTransaction }] = await w.features["solana:signTransaction"].signTransaction({
        account,
        transaction: new Uint8Array(tx.serialize({ requireAllSignatures: false })),
        chain: "solana:devnet",
      });
      return Transaction.from(signedTransaction);
    },
  };
}
