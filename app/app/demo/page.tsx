import type { Metadata } from "next";
import Link from "next/link";
import { SiteFooter, SiteHeader } from "@/components/site.tsx";
import { REPO } from "@/lib/site.ts";
import "../home.css";

export const metadata: Metadata = {
  title: "Demo and pitch",
  description: "A three-minute walk through Uncross on Solana devnet, and the pitch deck.",
};

export default function Demo() {
  return (
    <>
      <SiteHeader />
      <main>
        <section className="hero proof-hero">
          <h1>Demo and pitch</h1>
          <div>
            <p>Three minutes on the live devnet markets with test money: seal an order, hear the bell, try to read the book, check the proof.</p>
          </div>
        </section>
        <section className="band demo-band">
          <video className="demo-video" src="/uncross-demo.mp4" poster="/uncross-demo.jpg" controls playsInline preload="metadata" />
          <p className="band-note">
            The sniper figures in the video come from a simulation on recorded SOL prices, and the video says so. The voice is
            synthetic. <a href="/uncross-pitch.pdf">Pitch deck (PDF)</a> · <Link href="/trade">Trade a round</Link> ·{" "}
            <Link href="/proof">Proof</Link> · <a href={REPO}>Code</a>
          </p>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
