import { PublicKey } from "@solana/web3.js";

export const PROGRAM_ID = new PublicKey("F5n1ViD1FE1PTuxBY5v4hsoc4VG1sfDLkCiFPtbFntpg");

export const TEE_VALIDATOR = new PublicKey("MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo");
export const TEE_URL = "https://devnet-tee.magicblock.app";
export const DELEGATION_PROGRAM = new PublicKey("DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh");
export const PERMISSION_PROGRAM = new PublicKey("ACLseoPoyC3cBqoUtkbjZ4aDrkurZW86v19pXz2XQnp1");
export const VRF_PROGRAM = new PublicKey("Vrf1RNUjXmQGjmQrQLvJHs9SNkvDJEsRVFPkfSQUwGz");
export const VRF_QUEUE = new PublicKey("5hBR571xnXppuCPveTrctfTU7tJLSN94nq7kv7FRK5Tc");
export const HYDRA_PROGRAM = new PublicKey("eHyd5BU8QffvHi4GnXwxrK4WpS7pM2x9UGKHBWii7mf");
export const MAGIC_PROGRAM = new PublicKey("Magic11111111111111111111111111111111111111");
export const MAGIC_CONTEXT = new PublicKey("MagicContext1111111111111111111111111111111");
export const EPHEMERAL_VAULT = new PublicKey("MagicVau1t999999999999999999999999999999999");
export const ORACLE_PROGRAM = new PublicKey("PriCems5tHihc6UDXDjzjeawomAwBduWMGAi8ZUjppd");
export const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
export const SLOT_HASHES = new PublicKey("SysvarS1otHashes111111111111111111111111111");

export const CENT = 10_000;
export const DOLLAR = 1_000_000;
export const UP = 0;
export const DOWN = 1;
export type Side = typeof UP | typeof DOWN;

export const Phase = { Idle: 0, Open: 1, Locked: 2 } as const;
export const Outcome = { None: 0, Up: 1, Down: 2, Void: 3 } as const;

const bytes = (s: string) => new TextEncoder().encode(s);
const pda = (seeds: Uint8Array[], program = PROGRAM_ID) => PublicKey.findProgramAddressSync(seeds, program)[0];

export const exchangePda = () => pda([bytes("exchange")]);
export const marketPda = (id: number) => pda([bytes("market"), Uint8Array.of(id)]);
export const bookPda = (id: number) => pda([bytes("book"), Uint8Array.of(id)]);
export const seatPda = (owner: PublicKey) => pda([bytes("seat"), owner.toBytes()]);
export const permissionPda = (account: PublicKey) =>
  pda([bytes("permission:"), account.toBytes()], PERMISSION_PROGRAM);
export const ataFor = (mint: PublicKey, owner: PublicKey) =>
  pda([owner.toBytes(), TOKEN_PROGRAM.toBytes(), mint.toBytes()], ATA_PROGRAM);

export const CRANK_SEED = bytes("uncross heartbeat, one a market.");
export const crankPda = (market: PublicKey) =>
  pda([bytes("crank"), market.toBytes(), CRANK_SEED], HYDRA_PROGRAM);
export const programIdentity = () => pda([bytes("identity")]);

export const delegationPdas = (account: PublicKey) => ({
  buffer: pda([bytes("buffer"), account.toBytes()]),
  record: pda([bytes("delegation"), account.toBytes()], DELEGATION_PROGRAM),
  metadata: pda([bytes("delegation-metadata"), account.toBytes()], DELEGATION_PROGRAM),
});

/** The messages behind the program's own error codes, in words a trader can act on. */
const ERRORS: Record<number, string> = {
  6000: "Trading just closed for this round. The next one opens in a few seconds.",
  6001: "This market is paused.",
  6002: "The limit has to be between 1¢ and 99¢.",
  6003: "That order size is out of range.",
  6005: "Not enough balance for that order.",
  6006: "This market is full right now. Try the next round.",
  6007: "There was no sealed order left to cancel. The bell may already have rung.",
  6008: "This browser can't trade for that seat any more. Reopen your seat.",
  6009: "Your seat isn't sealed yet.",
  6010: "You still have an open position.",
  6014: "The test-money refill isn't available right now.",
};

export function explain(error: unknown): string {
  const text = error instanceof Error ? error.message : JSON.stringify(error);
  if (error instanceof Error && error.constructor.name === "Notice") return text;
  const code = /"Custom":\s*(\d+)/.exec(text)?.[1] ?? parseHex(/custom program error: 0x([0-9a-f]+)/i.exec(text)?.[1]);
  const known = code === undefined ? undefined : ERRORS[Number(code)];
  if (known) return known;
  if (/failed to fetch|network|timed? ?out|502|503|504/i.test(text)) return "The network didn't answer. Try again.";
  if (/blockhash/i.test(text)) return "That took too long to send. Try again.";
  return "The order didn't go through. Try again.";
}

const parseHex = (h?: string) => (h === undefined ? undefined : String(parseInt(h, 16)));
