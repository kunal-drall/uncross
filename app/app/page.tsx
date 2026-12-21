import Link from "next/link";
import { HeroStage, NextUp, Totals } from "@/components/home-live.tsx";
import { Ring } from "@/components/ring.tsx";
import { SiteFooter, SiteHeader } from "@/components/site.tsx";
import { Snipers } from "@/components/snipers.tsx";
import { explorer } from "@/lib/format.ts";
import { PROGRAM_ID } from "@/lib/uncross/constants.ts";
import "./home.css";

const PARTS = [
  {
    what: "Your order",
    where: "MagicBlock Private Ephemeral Rollup",
    why: "Orders wait in an account inside an Intel TDX enclave. Its access list is empty, so nobody can fetch it: not other traders, not the house, not us.",
    check: ["Try to read it", "/trade"],
  },
  {
    what: "The bell",
    where: "MagicBlock VRF",
    why: "Verifiable randomness picks the slot. We publish each round's seed once the round is over, so you can recompute every bell and see that none was moved.",
    check: ["Recompute the bells", "/proof"],
  },
  {
    what: "The price",
    where: "Pyth, on the rollup",
    why: "The program reads SOL, BTC and ETH from accounts that update about twenty times a second. It uses them to open, quote and settle.",
    check: ["See the feed", explorer("address", "ENYwebBThHzmzwPLAQvCucUTsjyfBSZdD9ViXksS4jPu")],
  },
  {
    what: "The clock",
    where: "Hydra, on the rollup",
    why: "A schedule stored on the rollup rings the bells and settles the rounds. If it ever stalls, any visitor's browser can set it off again.",
    check: ["How it runs", "/proof#parts"],
  },
  {
    what: "The money",
    where: "Solana",
    why: "Deposits sit in a vault that only the program can move. You cash out to your own token account.",
    check: ["Open the program", explorer("address", PROGRAM_ID.toBase58())],
  },
];

export default function Home() {
  return (
    <>
      <SiteHeader />
      <main>
        <section className="hero">
          <h1>Sixty-second markets where nobody goes first</h1>
          <div>
            <p>
              Will SOL be higher a minute from now? Orders stay sealed until a bell rings at a moment nobody can predict.
              Then they all trade at once, at one price.
            </p>
            <Link className="primary" href="/trade">
              Trade with $1,000 of test money
            </Link>
          </div>
        </section>
        <div className="hero-stage">
          <HeroStage />
        </div>
        <p className="hero-note">
          This is the live SOL market. The yellow band is every moment the next bell might ring.
        </p>

        <section className="band" id="snipers">
          <div className="band-head">
            <h2>Sniping barely pays when trades wait for a bell</h2>
            <p>
              On short markets, bots win by seeing a price move just before the quotes catch up. It got bad enough that
              Polymarket{" "}
              <a href="https://www.financemagnates.com/cryptocurrency/polymarket-introduces-dynamic-fees-to-curb-latency-arbitrage-in-short-term-crypto-markets/">
                added a fee to its 15-minute crypto markets
              </a>{" "}
              to blunt it. We didn&apos;t add a fee. We changed when trades happen.
            </p>
          </div>
          <Snipers />
          <p className="band-note">
            It isn&apos;t zero. When a bell happens to ring inside the sniper&apos;s head start, the sniper still wins
            that one. The longer the head start, the more often that happens. Drag the slider to see it.
          </p>
        </section>

        <section className="band bell-band" id="bell">
          <div className="band-head">
            <h2>Ring one yourself</h2>
            <p>
              Say the most you&apos;d pay, then ring the bell. This runs the same matching as the program: it finds the
              one price that trades the most shares.
            </p>
          </div>
          <Ring />
        </section>

        <section className="band" id="parts">
          <div className="band-head">
            <h2>What runs where</h2>
            <p>
              The order book is private and the results are public. Take away any one of these parts and the market
              stops being fair, or stops running.
            </p>
          </div>
          <ul className="parts">
            {PARTS.map(({ what, where, why, check }) => (
              <li key={what}>
                <h3>{what}</h3>
                <p className="parts-where">{where}</p>
                <p>{why}</p>
                {check[1].startsWith("/") ? (
                  <Link href={check[1]}>{check[0]}</Link>
                ) : (
                  <a href={check[1]}>{check[0]}</a>
                )}
              </li>
            ))}
          </ul>
        </section>

        <section className="band money-band" id="business">
          <div className="band-head">
            <h2>How it earns</h2>
            <p>
              Traders pay 1% of what a filled order costs. An order that doesn&apos;t fill costs nothing.
            </p>
          </div>
          <div className="earn">
            <div>
              <h3>Now</h3>
              <p>
                The program&apos;s own house quotes a cent either side of fair value at every bell, so a lone trader still
                gets a price. It can quote that tightly because it&apos;s rarely picked off. It earns the spread.
              </p>
            </div>
            <div>
              <h3>Next</h3>
              <p>
                Outside depositors fund the house and share what it earns. We take the fee.
              </p>
            </div>
            <div>
              <h3>Then</h3>
              <p>
                Other apps list their own short markets on the same sealed auction and keep part of the fee.
              </p>
            </div>
          </div>
          <Totals />
          <p className="small">Live from the three markets, in test dollars. Most of this flow is our own practice bots.</p>
        </section>

        <section className="band" id="limits">
          <div className="band-head">
            <h2>What isn&apos;t solved yet</h2>
          </div>
          <ul className="limits">
            <li>
              <strong>It&apos;s test money.</strong> Real money needs an audit, and a licence wherever event contracts are
              regulated.
            </li>
            <li>
              <strong>You trust the hardware.</strong> Order privacy rests on Intel TDX and on MagicBlock running it
              honestly. You can verify the enclave&apos;s attestation, but not every risk around it.
            </li>
            <li>
              <strong>We can still upgrade the program.</strong> We hold the upgrade key while we&apos;re testing.
            </li>
            <li>
              <strong>One batch holds 96 traders.</strong> Trader 97 is turned away until a line frees up.
            </li>
          </ul>
        </section>
        <NextUp />
      </main>
      <SiteFooter />
    </>
  );
}
