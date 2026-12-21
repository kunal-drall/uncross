import Link from "next/link";

/** Two step curves crossing, which is what the product does. */
export function Mark({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <path d="M0 5h13v22h19" fill="none" stroke="#1fb575" strokeWidth="7" />
      <path d="M0 27h19V5h13" fill="none" stroke="#ff6142" strokeWidth="7" />
      <rect x="9.5" y="9.5" width="13" height="13" rx="6.5" fill="#ffd21f" />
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
