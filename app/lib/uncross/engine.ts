/**
 * The program's matching and pricing, in TypeScript, for the interactive parts of the page.
 * Tests hold it to the same answers as the compiled program.
 */

export type Cross = { price: number; volume: number };

/** The one price that trades the most shares. Ties: least imbalance, then closest to `reference`. */
export function findCross(up: number[], down: number[], reference: number): Cross | null {
  let wantUp = up.slice(1).reduce((a, q) => a + q, 0);
  let wantDown = 0;
  let best: { volume: number; imbalance: number; distance: number; price: number } | null = null;
  for (let price = 1; price <= 99; price++) {
    wantDown += down[100 - price];
    const volume = Math.min(wantUp, wantDown);
    if (volume > 0) {
      const imbalance = Math.abs(wantUp - wantDown);
      const distance = Math.abs(price - reference);
      const better =
        !best ||
        volume > best.volume ||
        (volume === best.volume &&
          (imbalance < best.imbalance || (imbalance === best.imbalance && distance < best.distance)));
      if (better) best = { volume, imbalance, distance, price };
    }
    wantUp -= up[price];
  }
  return best && { price: best.price, volume: best.volume };
}

const PHI = [
  5000, 5398, 5793, 6179, 6554, 6915, 7257, 7580, 7881, 8159, 8413, 8643, 8849, 9032, 9192, 9332, 9452, 9554, 9641,
  9713, 9772, 9821, 9861, 9893, 9918, 9938, 9953, 9965, 9974, 9981, 9987,
];

function phi(zMilli: number): number {
  const z = Math.min(Math.abs(zMilli), 2_999);
  const step = Math.floor(z / 100);
  const upper = PHI[step] + Math.floor(((PHI[step + 1] - PHI[step]) * (z % 100)) / 100);
  return zMilli >= 0 ? upper : 10_000 - upper;
}

/** What an UP share is worth, in cents. `variance` is per second, in billionths squared. */
export function fairCents(price: number, strike: number, variance: number, msLeft: number): number {
  if (strike <= 0 || price <= 0) return 50;
  if (msLeft <= 0) return price >= strike ? 99 : 1;
  const distance = Math.trunc(((price - strike) * 1e9) / strike);
  const spread = Math.max(1, Math.floor(Math.sqrt(Math.floor((variance * msLeft) / 1_000))));
  const cents = Math.floor((phi(Math.trunc((distance * 1_000) / spread)) + 50) / 100);
  return Math.min(99, Math.max(1, cents));
}
