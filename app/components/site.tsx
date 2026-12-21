import Link from "next/link";
import { REPO } from "@/lib/site.ts";
import { Logo } from "./logo.tsx";

export function SiteHeader() {
  return (
    <header className="bar site-bar">
      <Logo />
      <nav className="site-nav" aria-label="Site">
        <Link href="/#snipers">Sniping</Link>
        <Link href="/proof">Proof</Link>
        <a href={REPO}>Code</a>
      </nav>
      <Link className="primary small-primary" href="/trade">
        Trade
      </Link>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="foot">
      <p>Test money on Solana devnet. Not an offer to trade anything real. Built for MagicBlock&apos;s Solana Blitz v11.</p>
      <nav aria-label="More">
        <Link href="/trade">Trade</Link>
        <Link href="/proof">Proof</Link>
        <a href={REPO}>Code</a>
      </nav>
    </footer>
  );
}
