import { attest } from "@/lib/attest.ts";

export const maxDuration = 30;
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    // Checking takes a few seconds, so visitors within ten minutes of each other share one.
    const headers = { "cache-control": "public, s-maxage=600" };
    return Response.json({ ok: true, checkedAt: Date.now(), ...(await attest()) }, { headers });
  } catch (error) {
    console.error("attestation", error);
    const reason = error instanceof Error ? error.message.split("\n")[0].slice(0, 200) : "Unknown error";
    return Response.json({ ok: false, checkedAt: Date.now(), reason }, { headers: { "cache-control": "no-store" } });
  }
}
