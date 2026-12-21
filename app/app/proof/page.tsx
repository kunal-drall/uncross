import type { Metadata } from "next";
import { Peek } from "@/components/peek.tsx";
import { SiteFooter, SiteHeader } from "@/components/site.tsx";
import { Attest, VerifyBells } from "@/components/verify.tsx";
import { explorer } from "@/lib/format.ts";
import { EXCHANGE_MINT, REPO } from "@/lib/site.ts";
import { crankPda, exchangePda, marketPda, PROGRAM_ID, TEE_URL } from "@/lib/uncross/constants.ts";
import "../home.css";

export const metadata: Metadata = {
  title: "Proof",
  description: "Recompute the bells, try to read the order book and check the enclave yourself.",
};

const onRollup = (kind: "tx" | "address", id: string) =>
  `https://explorer.solana.com/${kind}/${id}?cluster=custom&customUrl=${encodeURIComponent(TEE_URL)}`;

const ADDRESSES = [
  ["Program", PROGRAM_ID.toBase58(), explorer("address", PROGRAM_ID.toBase58())],
  ["Exchange, which holds the vault", exchangePda().toBase58(), explorer("address", exchangePda().toBase58())],
  ["Test dollar", EXCHANGE_MINT, explorer("address", EXCHANGE_MINT)],
  ["SOL market, on the rollup", marketPda(0).toBase58(), onRollup("address", marketPda(0).toBase58())],
  ["BTC market, on the rollup", marketPda(1).toBase58(), onRollup("address", marketPda(1).toBase58())],
  ["ETH market, on the rollup", marketPda(2).toBase58(), onRollup("address", marketPda(2).toBase58())],
  ["SOL heartbeat, on the rollup", crankPda(marketPda(0)).toBase58(), onRollup("address", crankPda(marketPda(0)).toBase58())],
];

export default function Proof() {
  return (
    <>
      <SiteHeader />
      <main>
        <section className="hero proof-hero">
          <h1>Check it yourself</h1>
          <div>
            <p>These checks run against the live markets while you watch.</p>
          </div>
        </section>

        <section className="band proof-band" id="bells">
          <div className="band-head">
            <h2>No bell was moved</h2>
            <p>
              Each round gets a random seed that stays inside the enclave. Every bell in the round comes from hashing
              that seed with the round and batch number. When the round ends the program publishes the seed, and your
              browser redoes the sum.
            </p>
          </div>
          <VerifyBells />
          <p className="band-note">
            A bell rings at the first heartbeat after it&apos;s due, so it can be a few slots late. A slot is about a
            hundredth of a second. When a round stops taking orders before the bell, the batch is handed back and nobody
            trades.
          </p>
        </section>

        <section className="band proof-band proof-pair" id="book">
          <div>
            <h2>Nobody can read the book</h2>
            <Peek market={0} />
          </div>
          <div>
            <h2>The enclave is genuine</h2>
            <p>
              The rollup hands over a quote signed by Intel&apos;s hardware. Our server checks it against Intel&apos;s
              certificates and tells you the result. The{" "}
              <a href={`${REPO}/blob/main/app/lib/attest.ts`}>check is one short file</a>, so you can run it
              without us.
            </p>
            <Attest />
          </div>
        </section>

        <section className="band proof-band" id="parts">
          <div className="band-head">
            <h2>Where to look</h2>
            <p>
              The heartbeat is a schedule stored on the rollup. It calls the program about six times a second and
              doesn&apos;t need a server of ours.
            </p>
          </div>
          <dl className="addresses">
            {ADDRESSES.map(([name, id, href]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>
                  <a href={href}>{id}</a>
                </dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="band proof-band" id="trust">
          <div className="band-head">
            <h2>What this doesn&apos;t prove</h2>
          </div>
          <ul className="limits">
            <li>
              <strong>Where the seed came from.</strong> The program accepts seeds only from MagicBlock&apos;s VRF. Your
              browser checks the bells against the seed, not the VRF proof itself.
            </li>
            <li>
              <strong>That nobody saw a seed early.</strong> That rests on the enclave. An operator who broke TDX could
              read the seed and the orders.
            </li>
            <li>
              <strong>That the program won&apos;t change.</strong> We hold the upgrade key while this runs on test
              money.
            </li>
            <li>
              <strong>That the other orders are strangers.</strong> The house is ours, and so are six practice bots.
              They have no access that you don&apos;t.
            </li>
          </ul>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
