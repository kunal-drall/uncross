import type { Metadata } from "next";
import { Desk } from "@/components/desk.tsx";

export const metadata: Metadata = { title: "Trade" };

export default function TradePage() {
  return <Desk />;
}
