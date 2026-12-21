import Link from "next/link";

/** Buyers and sellers crossing at one price. */
export function Mark({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <path d="M3 3l26 26" stroke="#1fb575" strokeWidth="8" />
      <path d="M29 3L3 29" stroke="#ff6142" strokeWidth="8" />
      <circle cx="16" cy="16" r="7" fill="#ffd21f" />
    </svg>
  );
}

export function Logo() {
  return (
    <Link href="/" className="logo">
      <Mark />
      Uncross
    </Link>
  );
}
