import { TEE_URL } from "@/lib/uncross/constants.ts";

export const maxDuration = 30;
export const revalidate = 600;

/** Asks the enclave to prove it is a genuine Intel TDX machine, and checks the proof here. */
export async function GET() {
  try {
    const { verifyTeeIntegrity } = (await import("@magicblock-labs/ephemeral-rollups-sdk")) as any;
    const result = await verifyTeeIntegrity(TEE_URL);
    return Response.json({ ok: result !== false, checkedAt: Date.now() });
  } catch (error) {
    console.error("attestation", error);
    return Response.json({ ok: false, checkedAt: Date.now() });
  }
}
