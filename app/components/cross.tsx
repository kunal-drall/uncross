import { count, plural } from "@/lib/format.ts";
import type { Cross } from "@/lib/uncross/engine.ts";

const W = 300;
const H = 150;

/**
 * The two sides of a batch. Down the page is fewer shares, across is the price of Up. Green falls as
 * Up gets dearer, red rises as Down gets cheaper, and everyone trades where they meet.
 */
export function CrossChart(props: {
  up: number[];
  down: number[];
  cross: Cross | null;
  /** Redraws with a sweep whenever this changes. */
  bell: number;
  mark?: { limit: number; label: string } | null;
}) {
  const { up, down, cross, bell, mark } = props;
  const wantUp = new Array<number>(100).fill(0);
  const wantDown = new Array<number>(100).fill(0);
  for (let p = 99, sum = 0; p >= 1; p--) wantUp[p] = sum += up[p];
  for (let p = 1, sum = 0; p <= 99; p++) wantDown[p] = sum += down[100 - p];

  const top = Math.max(8, Math.min(wantUp[1], wantDown[99]) * 1.15, (cross?.volume ?? 0) * 1.6);
  const x = (p: number) => (p / 100) * W;
  const y = (q: number) => H - Math.min(1, q / top) * H;
  const steps = (at: number[]) => {
    let d = `M0 ${y(at[1])}`;
    for (let p = 1; p <= 99; p++) d += `H${x(p - 0.5)}V${y(at[p])}`;
    return `${d}H${W}`;
  };
  const empty = wantUp[1] === 0 && wantDown[99] === 0;

  return (
    <figure className="cross">
      <div className="cross-plot">
        {empty ? (
          <p className="cross-empty">No orders in the last batch.</p>
        ) : (
          <>
            <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true" key={bell}>
              <path className="cross-up-area" d={`${steps(wantUp)}V${H}H0Z`} />
              <path className="cross-down-area" d={`${steps(wantDown)}V${H}H0Z`} />
              <path className="cross-up" d={steps(wantUp)} />
              <path className="cross-down" d={steps(wantDown)} />
            </svg>
            {mark && (
              <span className="cross-mark" style={{ left: `${mark.limit}%` }}>
                {mark.label}
              </span>
            )}
            {cross && (
              <span
                key={`at-${bell}`}
                className="cross-at"
                data-flip={cross.price > 68}
                style={{ left: `${cross.price}%`, top: `${(y(cross.volume) / H) * 100}%` }}
              >
                <b>{cross.price}¢</b> {plural(cross.volume, "share")}
              </span>
            )}
          </>
        )}
      </div>
      <figcaption>
        <span className="cross-key-up">Wants up</span>
        <span>price of up, 1¢ to 99¢</span>
        <span className="cross-key-down">Wants down</span>
        <span className="sr">
          {cross ? `${count(cross.volume)} shares traded at ${cross.price} cents` : "The two sides did not meet"}
        </span>
      </figcaption>
    </figure>
  );
}
