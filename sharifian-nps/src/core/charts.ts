// Layout for the server-rendered HTML charts (the importance–performance matrix and the 1–5 factor scale).
// Positions are percentages of the plot box, so the chart scales with its container while text keeps its
// pixel size. RTL: low values sit on the right and grow leftwards, like the histogram (D139).
import type { Matrix, Quadrant } from './insights.ts';

export interface Axis {
  min: number;
  max: number;
  ticks: number[];
}

const round = (v: number) => Math.round(v * 1e6) / 1e6;

function ticksOf(min: number, max: number, step: number): number[] {
  const out: number[] = [];
  for (let v = min; v <= max + 1e-9; v += step) out.push(round(v));
  return out;
}

/**
 * The data range padded by `pad`, snapped outwards to `step`, kept inside [lo, hi] and at least `minSpan` wide.
 * Tick spacing grows with the span so an axis never carries more than about eight labels.
 */
export function paddedAxis(
  values: readonly number[],
  o: { step: number; pad: number; lo: number; hi: number; minSpan: number },
): Axis {
  let min = values.length ? Math.max(o.lo, Math.floor(round((Math.min(...values) - o.pad) / o.step)) * o.step) : o.lo;
  let max = values.length ? Math.min(o.hi, Math.ceil(round((Math.max(...values) + o.pad) / o.step)) * o.step) : o.hi;
  // Widen one step at a time, alternating sides, until the minimum span (or the whole scale) is reached.
  let grow = 'max';
  while (round(max - min) < o.minSpan && (min > o.lo || max < o.hi)) {
    if ((grow === 'max' && max < o.hi) || min <= o.lo) max = Math.min(o.hi, max + o.step);
    else min = Math.max(o.lo, min - o.step);
    grow = grow === 'max' ? 'min' : 'max';
  }
  min = round(min);
  max = round(max);
  const span = max - min;
  const tickStep = [o.step, o.step * 2, o.step * 5, o.step * 10].find((s) => span / s <= 8) ?? o.step * 10;
  return { min, max, ticks: ticksOf(Math.ceil(round(min / tickStep)) * tickStep, max, tickStep) };
}

/** Position of `value` on `axis` in percent (0 = the axis minimum). */
export function axisPct(axis: Axis, value: number): number {
  return axis.max === axis.min ? 50 : round(((value - axis.min) / (axis.max - axis.min)) * 100);
}

/** Position on the 1–5 rating scale in percent: 1 → 0 %, 5 → 100 %. */
export function ratingPct(value: number): number {
  return round(((Math.min(5, Math.max(1, value)) - 1) / 4) * 100);
}

export type LabelSide = 'left' | 'right' | 'above' | 'below';

export interface MatrixViewPoint {
  /** 1-based number shown inside the dot and in the table. */
  no: number;
  key: string;
  label: string;
  n: number;
  mean: number;
  importance: number;
  quadrant: Quadrant;
  /** Percent from the right edge (low performance on the right) and from the top (high importance on top). */
  right: number;
  top: number;
  /** Where the direct label goes, chosen so labels avoid each other, the dots and the quadrant titles. */
  side: LabelSide;
}

export interface MatrixView {
  x: Axis;
  y: Axis;
  midRight: number;
  midTop: number;
  points: MatrixViewPoint[];
  xTicks: { value: number; right: number }[];
  yTicks: { value: number; top: number }[];
}

interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

const overlap = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));

/**
 * Lays out the matrix for a plot of about `width` × `height` px (the label estimate only; the chart itself is
 * fluid). Label widths are estimated from the character count, since the server cannot measure text.
 */
export function matrixView(
  m: Matrix,
  quadrantLabels: Record<Quadrant, string>,
  plot: { width: number; height: number } = { width: 560, height: 320 },
): MatrixView | null {
  if (!m.points.length || m.midX === null || m.midY === null) return null;
  const x = paddedAxis([...m.points.map((p) => p.mean), m.midX], { step: 0.5, pad: 0.15, lo: 1, hi: 5, minSpan: 1 });
  const y = paddedAxis([...m.points.map((p) => p.importance), m.midY], { step: 0.1, pad: 0.05, lo: -1, hi: 1, minSpan: 0.4 });
  const right = (v: number) => axisPct(x, v);
  const top = (v: number) => round(100 - axisPct(y, v));
  const W = plot.width;
  const H = plot.height;
  const R = 11; // dot radius in px, ring included
  const LH = 18; // label line height
  const textWidth = (text: string, px: number) => text.length * px * 0.52 + 8;

  // Coordinates below are px measured from the right edge (x) and the top (y).
  const midRight = right(m.midX);
  const midTop = top(m.midY);
  const corner = (q: Quadrant): Box => {
    const w = Math.min(textWidth(quadrantLabels[q], 11), W * 0.46);
    const h = 16;
    const xr = q === 'urgent' || q === 'deprioritise';
    const yt = q === 'urgent' || q === 'strength';
    return {
      x0: xr ? 4 : W - 4 - w,
      x1: xr ? 4 + w : W - 4,
      y0: yt ? 4 : H - 4 - h,
      y1: yt ? 4 + h : H - 4,
    };
  };
  const obstacles: Box[] = (['urgent', 'strength', 'deprioritise', 'overinvested'] as const).map(corner);
  const centres = m.points.map((p) => ({ cx: (right(p.mean) / 100) * W, cy: (top(p.importance) / 100) * H }));
  for (const c of centres) obstacles.push({ x0: c.cx - R, x1: c.cx + R, y0: c.cy - R, y1: c.cy + R });

  // Most important factors first: their labels get the first choice of position.
  const order = m.points.map((_, i) => i).sort((a, b) => m.points[b]!.importance - m.points[a]!.importance);
  const sides: LabelSide[] = new Array<LabelSide>(m.points.length).fill('left');
  for (const i of order) {
    const p = m.points[i]!;
    const { cx, cy } = centres[i]!;
    const w = textWidth(p.label, 12);
    const candidates: [LabelSide, Box][] = [
      ['left', { x0: cx + R + 4, x1: cx + R + 4 + w, y0: cy - LH / 2, y1: cy + LH / 2 }],
      ['right', { x0: cx - R - 4 - w, x1: cx - R - 4, y0: cy - LH / 2, y1: cy + LH / 2 }],
      ['above', { x0: cx - w / 2, x1: cx + w / 2, y0: cy - R - 2 - LH, y1: cy - R - 2 }],
      ['below', { x0: cx - w / 2, x1: cx + w / 2, y0: cy + R + 2, y1: cy + R + 2 + LH }],
    ];
    let best: [LabelSide, Box] = candidates[0]!;
    let bestCost = Number.POSITIVE_INFINITY;
    for (const candidate of candidates) {
      const box = candidate[1];
      const outside =
        Math.max(0, -box.x0) * LH + Math.max(0, box.x1 - W) * LH + Math.max(0, -box.y0) * w + Math.max(0, box.y1 - H) * w;
      const cost = obstacles.reduce((sum, o) => sum + overlap(box, o), 0) + outside * 2;
      if (cost < bestCost - 1e-9) {
        best = candidate;
        bestCost = cost;
      }
      if (cost === 0) break;
    }
    sides[i] = best[0];
    obstacles.push(best[1]);
  }

  return {
    x,
    y,
    midRight,
    midTop,
    points: m.points.map((p, i) => ({
      no: i + 1,
      key: p.key,
      label: p.label,
      n: p.n,
      mean: p.mean,
      importance: p.importance,
      quadrant: p.quadrant,
      right: right(p.mean),
      top: top(p.importance),
      side: sides[i] ?? 'left',
    })),
    xTicks: x.ticks.map((value) => ({ value, right: right(value) })),
    yTicks: y.ticks.map((value) => ({ value, top: top(value) })),
  };
}
