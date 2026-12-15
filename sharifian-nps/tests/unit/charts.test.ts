import { describe, expect, it } from 'vitest';
import { axisPct, matrixView, paddedAxis, ratingPct } from '../../src/core/charts.ts';
import { importancePerformance, type FactorStat } from '../../src/core/insights.ts';

const X = { step: 0.5, pad: 0.15, lo: 1, hi: 5, minSpan: 1 };
const Y = { step: 0.1, pad: 0.05, lo: -1, hi: 1, minSpan: 0.4 };

describe('paddedAxis', () => {
  it('pads the data range and snaps it outwards to the step', () => {
    expect(paddedAxis([3.83, 4.24, 4.13, 4.19, 3.23, 3.93], X)).toEqual({ min: 3, max: 4.5, ticks: [3, 3.5, 4, 4.5] });
    expect(paddedAxis([0.57, 0.85, 0.28, 0.72, 0.44], Y)).toEqual({
      min: 0.2, max: 0.9, ticks: [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9],
    });
  });

  it('never leaves the scale, and widens a narrow range to the minimum span', () => {
    expect(paddedAxis([4.9, 5], X)).toMatchObject({ min: 4, max: 5 });
    expect(paddedAxis([1, 1.1], X)).toMatchObject({ min: 1, max: 2 });
    expect(paddedAxis([0.5], Y)).toMatchObject({ min: 0.3, max: 0.7 });
    expect(paddedAxis([], X)).toMatchObject({ min: 1, max: 5 });
  });

  it('spaces ticks out on a wide range (at most about eight labels)', () => {
    expect(paddedAxis([-0.8, 0.9], Y)).toEqual({ min: -0.9, max: 1, ticks: [-0.5, 0, 0.5, 1] });
    expect(paddedAxis([0.1, 0.9], Y).ticks).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1]);
  });

  it('positions in percent; the 1–5 rating scale maps 1 → 0 % and 5 → 100 %', () => {
    expect(axisPct({ min: 3, max: 4.5, ticks: [] }, 3.75)).toBe(50);
    expect(ratingPct(1)).toBe(0);
    expect(ratingPct(4.25)).toBe(81.25);
    expect(ratingPct(5)).toBe(100);
    expect(ratingPct(7)).toBe(100);
  });
});

const stat = (key: FactorStat['key'], mean: number, importance: number | null, n = 40): FactorStat => ({
  key, label: key, n, mean, importance,
  byCategory: { promoter: { n: 0, mean: null }, passive: { n: 0, mean: null }, detractor: { n: 0, mean: null } },
});

describe('matrixView', () => {
  it('nothing to draw without plotted factors', () => {
    expect(matrixView(importancePerformance([]))).toBeNull();
    expect(matrixView(importancePerformance([stat('r_packaging', 3, null)]))).toBeNull();
  });

  it('RTL positions: low performance on the right, high importance on top; midlines at the means', () => {
    const m = importancePerformance([
      stat('r_quality', 4.2, 0.6), stat('r_consistency', 3.2, 0.8), stat('r_ordering', 3.7, 0.2), stat('r_sales_team', 4.1, 0.4),
    ]);
    const v = matrixView(m)!;
    expect(v.x).toMatchObject({ min: 3, max: 4.5 });
    expect(v.y).toMatchObject({ min: 0.1, max: 0.9 });
    const by = Object.fromEntries(v.points.map((p) => [p.key, p]));
    expect(by.r_consistency).toMatchObject({ no: 2, quadrant: 'urgent', right: axisPct(v.x, 3.2), top: 100 - axisPct(v.y, 0.8) });
    expect(by.r_consistency!.right).toBeCloseTo(13.33, 2); // near the right edge: weakest
    expect(by.r_quality!.right).toBeCloseTo(80, 6); // near the left edge: strongest
    expect(v.midRight).toBeCloseTo(axisPct(v.x, 3.8), 6);
    expect(v.midTop).toBeCloseTo(100 - axisPct(v.y, 0.5), 6);
    expect(v.xTicks.map((t) => t.right)).toEqual([0, 33.333333, 66.666667, 100]);
    expect(v.yTicks[0]).toEqual({ value: 0.1, top: 100 });
  });

  it('a label never leaves the plot: a factor at the left edge gets its label on the right of the dot', () => {
    // A mean of 5 is the end of the scale, so padding cannot move it off the edge.
    const v = matrixView(importancePerformance([stat('r_quality', 5, 0.5), stat('r_packaging', 3, 0.3)]))!;
    const best = v.points.find((p) => p.key === 'r_quality')!;
    expect(best.right).toBe(100);
    expect(best.side).toBe('right');
    expect(v.points.find((p) => p.key === 'r_packaging')!.side).toBe('left');
  });

  it('labels of nearby factors do not overlap: the second one moves to another side', () => {
    const v = matrixView(
      importancePerformance([stat('r_quality', 3.6, 0.6), stat('r_consistency', 3.62, 0.59), stat('r_packaging', 3.0, 0.1), stat('r_ordering', 4.4, 0.2)]),
    )!;
    const a = v.points.find((p) => p.key === 'r_quality')!;
    const b = v.points.find((p) => p.key === 'r_consistency')!;
    expect(a.side).not.toBe(b.side);
  });
});
