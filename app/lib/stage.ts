import type { LiveMarket } from "./live.ts";
import { Outcome, Phase } from "./uncross/constants.ts";
import { price as formatPrice } from "./format.ts";

export type Fill = { ts: number; price: number; oracle: number; side: number; qty: number; round: number };
export type StageOptions = { decimals: number; fills: () => Fill[]; compact: boolean };

type Rgb = [number, number, number];
const UP: [Rgb, Rgb] = [[222, 244, 231], [38, 194, 129]];
const DOWN: [Rgb, Rgb] = [[255, 229, 222], [255, 97, 66]];
const INK = "#0f1211";
const BELL = "#ffd21f";

const mix = ([a, b]: [Rgb, Rgb], t: number) =>
  `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(" ")})`;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * The market as one picture. The strike price splits the stage into two fields, and whichever side
 * is winning takes the stronger colour. The yellow band is every moment the next bell might ring.
 */
export function runStage(canvas: HTMLCanvasElement, live: LiveMarket, options: StageOptions): () => void {
  const ctx = canvas.getContext("2d")!;
  const font = getComputedStyle(canvas).fontFamily;
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let [width, height, frame] = [0, 0, 0];
  let [lead, range, shown, before] = [0, 0, 0, performance.now()];
  let flash = 0;

  const resize = () => {
    const box = canvas.getBoundingClientRect();
    const dpr = Math.min(devicePixelRatio || 1, 2);
    [width, height] = [box.width, box.height];
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();
  const quiet = live.onBell(() => void (flash = 1));

  const text = (s: string, x: number, y: number, size: number, weight = 600, align: CanvasTextAlign = "left") => {
    ctx.font = `${weight} ${size}px ${font}`;
    ctx.textAlign = align;
    ctx.fillText(s, x, y);
  };

  function draw(at: number) {
    frame = requestAnimationFrame(draw);
    const dt = Math.min(at - before, 100);
    before = at;
    if (width === 0) return;
    const m = live.market;
    const tick = live.price;
    const ease = (from: number, to: number, ms: number) => (calm ? to : from + (to - from) * (1 - Math.exp(-dt / ms)));

    const wide = width > 640;
    const left = options.compact ? 0 : wide ? 236 : Math.min(142, width * 0.36);
    const right = width - (wide ? 104 : 74);
    const track = wide ? 44 : 34;
    const bottom = height - track;
    const middle = bottom / 2;

    if (!m || !tick || m.strike === 0) {
      ctx.fillStyle = mix(UP, 0);
      ctx.fillRect(0, 0, width, middle);
      ctx.fillStyle = mix(DOWN, 0);
      ctx.fillRect(0, middle, width, height - middle);
      return;
    }

    const [open, close, lock] = [m.openTs * 1_000, m.closeTs * 1_000, m.lockTs * 1_000];
    const settled = m.phase === Phase.Idle && m.history[0]?.round === m.round ? m.history[0] : null;
    const final = settled ? settled.close : tick.price;
    shown = shown === 0 || Math.abs(shown - final) / final > 0.01 ? final : ease(shown, final, 90);

    // Start from the last price before the round opened, so the line has no gap at its left edge.
    const first = live.ticks.findLastIndex((t) => t.ms <= open);
    const path = live.ticks.slice(Math.max(first, 0)).filter((t) => t.ms <= close + 400);
    const swing = Math.max(m.strike * 0.0002, ...path.map((t) => Math.abs(t.price - m.strike)), Math.abs(shown - m.strike));
    range = range === 0 ? swing * 1.35 : ease(range, swing * 1.35, 260);
    const target = settled
      ? settled.outcome === Outcome.Up ? 1 : settled.outcome === Outcome.Down ? -1 : 0
      : clamp((shown - m.strike) / (m.strike * 0.00006), -1, 1);
    lead = ease(lead, target, 180);
    flash = ease(flash, 0, 320);

    const x = (ms: number) => left + ((ms - open) / (close - open)) * (right - left);
    const y = (p: number) => middle - ((p - m.strike) / range) * (middle - 14);

    // Two fields. The winner is strong, the loser fades.
    ctx.fillStyle = mix(UP, clamp(0.12 + Math.max(lead, 0) * 0.88, 0, 1));
    ctx.fillRect(0, 0, width, middle);
    ctx.fillStyle = mix(DOWN, clamp(0.12 + Math.max(-lead, 0) * 0.88, 0, 1));
    ctx.fillRect(0, middle, width, height - middle);

    ctx.fillStyle = "#fff";
    ctx.fillRect(0, bottom, width, track);

    const now = Math.min(live.now(), close);
    const live_ = m.phase === Phase.Open;

    // Every moment the next bell might ring.
    if (live_ && now < lock) {
      const from = Math.max(live.slotTime(m.batchOpenSlot + m.params.minSlots), now);
      const to = Math.min(live.slotTime(m.batchOpenSlot + m.params.minSlots + m.params.jitterSlots), lock);
      if (to > from) {
        ctx.fillStyle = BELL;
        ctx.fillRect(x(from), 0, x(to) - x(from), height);
      }
    }

    // The strike.
    ctx.fillStyle = INK;
    ctx.fillRect(0, middle - 1, width, 2);

    // Where orders close.
    if (!settled) {
      ctx.globalAlpha = 0.55;
      for (let dash = 0; dash < bottom; dash += 9) ctx.fillRect(x(lock), dash, 1.5, 4);
      ctx.globalAlpha = 1;
      if (wide) {
        ctx.save();
        ctx.translate(x(lock) + 15, 12);
        ctx.rotate(Math.PI / 2);
        text("orders close", 0, 0, 12, 500);
        ctx.restore();
      }
    }

    // The price.
    if (path.length > 0) {
      ctx.beginPath();
      for (const t of path) ctx.lineTo(x(Math.max(t.ms, open)), y(t.price));
      const headX = x(settled ? close : clamp(now, open, close));
      ctx.lineTo(headX, y(shown));
      ctx.strokeStyle = INK;
      ctx.lineWidth = wide ? 3 : 2.5;
      ctx.lineJoin = ctx.lineCap = "round";
      // The result is written over the line once the round is settled.
      if (settled) ctx.globalAlpha = 0.28;
      ctx.stroke();
      ctx.globalAlpha = 1;

      // Your own fills, where they happened.
      for (const f of options.fills()) {
        if (f.round !== m.round) continue;
        const [fx, fy] = [x(f.ts * 1_000 + 500), y(f.oracle)];
        const s = f.side === 0 ? -1 : 1;
        ctx.beginPath();
        ctx.moveTo(fx, fy + 7 * s);
        ctx.lineTo(fx - 9, fy + 22 * s);
        ctx.lineTo(fx + 9, fy + 22 * s);
        ctx.closePath();
        ctx.fillStyle = "#fff";
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      const headY = y(shown);
      ctx.beginPath();
      ctx.arc(headX, headY, 6 + flash * 16, 0, Math.PI * 2);
      ctx.fillStyle = flash > 0.05 ? BELL : INK;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(headX, headY, 6, 0, Math.PI * 2);
      ctx.fillStyle = INK;
      ctx.fill();

      const label = formatPrice(shown, options.decimals);
      ctx.font = `650 ${wide ? 17 : 14}px ${font}`;
      const w = ctx.measureText(label).width + 18;
      const h = wide ? 30 : 25;
      const lx = Math.min(headX + 14, width - w - 6);
      const ly = clamp(headY - h / 2, 4, bottom - h - 4);
      ctx.beginPath();
      ctx.roundRect(lx, ly, w, h, 3);
      ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.textBaseline = "middle";
      text(label, lx + 9, ly + h / 2 + 1, wide ? 17 : 14, 650);
      ctx.textBaseline = "alphabetic";
    }

    // The bell track: when each bell rang, and the one price everybody got.
    ctx.fillStyle = INK;
    ctx.fillRect(0, bottom, width, 1);
    const bells = m.tape.filter((t) => t.round === m.round);
    let lastX = Infinity;
    for (const bell of bells) {
      const bx = x(bell.ts * 1_000 + 500);
      ctx.fillStyle = INK;
      ctx.fillRect(bx - 0.75, bottom, 1.5, 7);
      if (lastX - bx < (wide ? 27 : 24)) continue;
      lastX = bx;
      ctx.globalAlpha = bell.volume > 0 ? 1 : 0.5;
      text(`${bell.price}¢`, bx, bottom + (wide ? 28 : 23), wide ? 14 : 12, bell.volume > 0 ? 700 : 500, "center");
      ctx.globalAlpha = 1;
    }
  }
  frame = requestAnimationFrame(draw);

  return () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
    quiet();
  };
}
