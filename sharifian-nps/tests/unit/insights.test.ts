import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { EventLite } from '../../src/core/analytics.ts';
import type { FollowupQuestion } from '../../src/core/followup.ts';
import {
  callSummary, countTexts, csat, dropouts, factorStats, importancePerformance, MATRIX_MIN_N, pearson, priorities,
  heardFromAnalysis, productKey, quadrant, ranks, requestedProducts, shippingAnalysis, shippingProblemRate, spearman,
  splitProducts, type FactorStat,
} from '../../src/core/insights.ts';
import { row } from '../fixtures/rows.ts';

const survey = JSON.parse(readFileSync('config/survey.fa.json', 'utf8')) as {
  lastOrder: { options: { id: string; label: string }[] };
  followup: { questions: FollowupQuestion[] };
};
const themesFile = JSON.parse(readFileSync('config/themes.json', 'utf8')) as { productStopwords: string[] };

describe('spearman (spec §8)', () => {
  it('ranks ties by their mean position', () => {
    expect(ranks([10, 20, 20, 30])).toEqual([1, 2.5, 2.5, 4]);
    expect(ranks([3, 1, 2])).toEqual([3, 1, 2]);
    expect(ranks([])).toEqual([]);
  });

  it('perfect agreement is +1, perfect disagreement −1, and any monotonic relation counts as perfect', () => {
    expect(spearman([1, 2, 3, 4, 5], [2, 4, 6, 8, 10])).toBeCloseTo(1, 12);
    expect(spearman([1, 2, 3, 4, 5], [10, 8, 6, 4, 2])).toBeCloseTo(-1, 12);
    expect(spearman([1, 2, 3, 4, 5], [1, 4, 9, 16, 25])).toBeCloseTo(1, 12);
  });

  it('a constant side has no correlation (null, not NaN)', () => {
    expect(spearman([1, 2, 3, 4, 5], [3, 3, 3, 3, 3])).toBeNull();
    expect(spearman([4, 4, 4, 4, 4, 4], [0, 3, 6, 8, 9, 10])).toBeNull();
    expect(pearson([], [])).toBeNull();
  });

  it('fewer than 5 pairs is too little data (D107)', () => {
    expect(spearman([1, 2, 3, 4], [1, 2, 3, 4])).toBeNull();
    expect(spearman([], [])).toBeNull();
    expect(() => spearman([1, 2], [1])).toThrow();
  });

  it('matches known values, with and without ties', () => {
    // Textbook example (IQ vs. hours of TV, no ties): rho = −29/165.
    const iq = [106, 100, 86, 101, 99, 103, 97, 113, 112, 110];
    const tv = [7, 27, 2, 50, 28, 29, 20, 12, 6, 17];
    expect(spearman(iq, tv)).toBeCloseTo(-29 / 165, 12);
    // With a tie: ranks [1, 2.5, 2.5, 4, 5] vs [1, 3, 2, 4, 5] → 9.5 / √95.
    expect(spearman([1, 2, 2, 3, 4], [1, 3, 2, 4, 5])).toBeCloseTo(9.5 / Math.sqrt(95), 12);
  });
});

describe('quadrant() of the importance–performance matrix (spec §8)', () => {
  const midX = 3;
  const midY = 0.3;
  it('gives each of the four quadrants', () => {
    expect(quadrant(2, 0.5, midX, midY)).toBe('urgent');
    expect(quadrant(4, 0.5, midX, midY)).toBe('strength');
    expect(quadrant(2, 0.1, midX, midY)).toBe('deprioritise');
    expect(quadrant(4, 0.1, midX, midY)).toBe('overinvested');
  });

  it('a point on a midline counts as high, so no point is left without a quadrant (D107)', () => {
    expect(quadrant(3, 0.3, midX, midY)).toBe('strength');
    expect(quadrant(3, 0.1, midX, midY)).toBe('overinvested');
    expect(quadrant(2, 0.3, midX, midY)).toBe('urgent');
  });
});

const stat = (key: FactorStat['key'], mean: number | null, importance: number | null, n = 40): FactorStat => ({
  key, label: key, n, mean, importance,
  byCategory: { promoter: { n: 0, mean: null }, passive: { n: 0, mean: null }, detractor: { n: 0, mean: null } },
});

describe('factors and the matrix', () => {
  it('factorStats: n, mean, means per category and importance per factor', () => {
    // r_consistency follows the score exactly; r_packaging is constant; r_ordering has only 4 answers.
    const scores = [0, 2, 4, 6, 7, 8, 9, 10];
    const consistency = [1, 1, 2, 3, 3, 4, 5, 5];
    const rows = scores.map((nps, i) =>
      row(nps, {
        ratings: {
          r_quality: null, r_consistency: consistency[i] ?? null, r_packaging: 3, r_sales_team: null,
          r_ordering: i < 4 ? 2 : null,
        },
      }),
    );
    const stats = factorStats(rows, (k) => `label:${k}`);
    const by = Object.fromEntries(stats.map((s) => [s.key, s]));
    expect(stats.map((s) => s.key)).toEqual(['r_quality', 'r_consistency', 'r_ordering', 'r_sales_team', 'r_packaging']);
    expect(by.r_consistency).toMatchObject({ label: 'label:r_consistency', n: 8, mean: 3 });
    expect(by.r_consistency!.importance).toBeGreaterThan(0.95);
    expect(by.r_consistency!.byCategory).toEqual({
      promoter: { n: 2, mean: 5 }, passive: { n: 2, mean: 3.5 }, detractor: { n: 4, mean: 1.75 },
    });
    expect(by.r_packaging).toMatchObject({ n: 8, mean: 3, importance: null }); // no variation
    expect(by.r_ordering).toMatchObject({ n: 4, mean: 2, importance: null }); // fewer than 5 pairs
    expect(by.r_quality).toMatchObject({ n: 0, mean: null, importance: null });
  });

  it('midlines are the means of the plotted factors; factors without importance are listed apart', () => {
    const m = importancePerformance([
      stat('r_quality', 4.2, 0.6), stat('r_consistency', 3.1, 0.55), stat('r_ordering', 3.8, 0.1),
      stat('r_sales_team', 2.5, 0.2), stat('r_packaging', null, null, 0),
    ]);
    expect(m.midX).toBeCloseTo(3.4, 12);
    expect(m.midY).toBeCloseTo(0.3625, 12);
    expect(Object.fromEntries(m.points.map((p) => [p.key, p.quadrant]))).toEqual({
      r_quality: 'strength', r_consistency: 'urgent', r_ordering: 'overinvested', r_sales_team: 'deprioritise',
    });
    expect(m.excluded.map((s) => s.key)).toEqual(['r_packaging']);
    expect(m.lowSample).toBe(false);
  });

  it(`warns under ${MATRIX_MIN_N} pairs for any plotted factor`, () => {
    expect(importancePerformance([stat('r_quality', 4, 0.5, 29), stat('r_packaging', 3, 0.2, 80)])).toMatchObject({ minN: 29, lowSample: true });
    expect(importancePerformance([stat('r_quality', 4, 0.5, 30)])).toMatchObject({ minN: 30, lowSample: false });
    expect(importancePerformance([])).toMatchObject({ points: [], midX: null, midY: null, lowSample: true });
  });

  it('the 3 priorities: importance rank + weakness rank, lowest first (D108)', () => {
    const m = importancePerformance([
      stat('r_quality', 4.2, 0.6), stat('r_consistency', 3.1, 0.55), stat('r_ordering', 3.8, 0.1), stat('r_sales_team', 2.5, 0.2),
    ]);
    // Sums: consistency 2+2=4, sales team 3+1=4 (tie → more important first), quality 1+4=5, ordering 4+3=7.
    expect(priorities(m.points).map((p) => [p.key, p.score])).toEqual([['r_consistency', 4], ['r_sales_team', 4], ['r_quality', 5]]);
    expect(priorities(m.points.slice(0, 2))).toHaveLength(2);
  });
});

describe('KPI cards', () => {
  it('CSAT is the mean of every rating given', () => {
    const rows = [
      row(9, { ratings: { r_quality: 5, r_consistency: 4, r_ordering: null, r_sales_team: null, r_packaging: null } }),
      row(3, { ratings: { r_quality: null, r_consistency: null, r_ordering: null, r_sales_team: null, r_packaging: 3 } }),
      row(7),
    ];
    expect(csat(rows)).toEqual({ mean: 4, ratings: 3, responses: 2 });
    expect(csat([row(5)])).toEqual({ mean: null, ratings: 0, responses: 0 });
  });

  it('shipping problem rate counts only those who answered question 8 (D109)', () => {
    const rows = [
      row(9, { lastOrder: ['on_time_ok'] }), row(7, { lastOrder: ['bit_late'] }),
      row(2, { lastOrder: ['bit_late', 'damaged_incomplete'] }), row(10), row(5),
    ];
    expect(shippingProblemRate(rows)).toEqual({ rate: 2 / 3, problems: 2, answered: 3 });
    expect(shippingProblemRate([row(9)])).toEqual({ rate: null, problems: 0, answered: 0 });
  });
});

describe('shipping and payment', () => {
  it('question 8: distribution over who answered, and the NPS of overlapping groups (D110)', () => {
    const rows = [
      row(10, { lastOrder: ['on_time_ok'] }), row(9, { lastOrder: ['on_time_ok'] }),
      row(8, { lastOrder: ['bit_late'] }), row(3, { lastOrder: ['very_late', 'damaged_incomplete'] }),
      row(0, { lastOrder: ['bit_late', 'damaged_incomplete'] }), row(6),
    ];
    const s = shippingAnalysis(rows, survey.lastOrder.options);
    expect(s.answered).toBe(5);
    expect(s.distribution.map((d) => [d.id, d.count])).toEqual([
      ['on_time_ok', 2], ['bit_late', 2], ['very_late', 1], ['damaged_incomplete', 2],
    ]);
    expect(s.distribution[0]!.share).toBeCloseTo(0.4, 12);
    const groups = Object.fromEntries(s.groups.map((g) => [g.key, g]));
    expect(groups.only_ok).toMatchObject({ n: 2, nps: 100, lowSample: true });
    expect(groups.any_problem).toMatchObject({ n: 3 }); // 8, 3, 0 → (0 − 2) / 3
    expect(groups.any_problem!.nps).toBeCloseTo(-200 / 3, 10);
    expect(groups.damaged_incomplete).toMatchObject({ n: 2, nps: -100 });
    expect(groups.on_time_ok).toBeUndefined(); // shown as «فقط سالم و به‌موقع» instead
  });

  it('«از کجا با ما آشنا شدید؟»: counts and shares of who answered, and the NPS of each source (D157)', () => {
    const options = [
      { id: 'instagram', label: 'اینستاگرام' }, { id: 'google', label: 'گوگل' },
      { id: 'friends', label: 'دوستان' }, { id: 'other', label: 'سایر' },
    ];
    const rows = [
      row(10, { heardFrom: 'friends' }), row(9, { heardFrom: 'friends' }), row(3, { heardFrom: 'google' }),
      row(8, { heardFrom: 'instagram' }), row(7), // skipped the question
    ];
    const out = heardFromAnalysis(rows, options);
    expect(out.answered).toBe(4);
    expect(out.distribution.map((o) => [o.id, o.count, o.share])).toEqual([
      ['instagram', 1, 0.25], ['google', 1, 0.25], ['friends', 2, 0.5], ['other', 0, 0],
    ]);
    const groups = Object.fromEntries(out.groups.map((g) => [g.key, g]));
    expect(groups.friends).toMatchObject({ n: 2, nps: 100 });
    expect(groups.google).toMatchObject({ n: 1, nps: -100 });
    expect(groups.other).toMatchObject({ n: 0, nps: null });
  });
});

describe('requested products (spec §6.12, D111)', () => {
  it('splits a free-text answer at Persian and Latin separators and the word «و»', () => {
    expect(splitProducts('زعفران نیم‌مثقالی، دارچین لوله‌ای و هل سبز / زیره+فلفل سفید؛ جوز هندی.')).toEqual([
      'زعفران نیم‌مثقالی', 'دارچین لوله‌ای', 'هل سبز', 'زیره', 'فلفل سفید', 'جوز هندی',
    ]);
    expect(splitProducts('زولبیا\nادویه‌ی کاری')).toEqual(['زولبیا', 'ادویه‌ی کاری']); // «و» inside a word stays
    expect(splitProducts('  ،  ')).toEqual([]);
  });

  it('one key for spelling variants: Arabic ي/ك, half-space, space, diacritics', () => {
    const key = productKey('زعفران نیم‌مثقالی');
    expect(productKey('زعفران نیم مثقالی')).toBe(key);
    expect(productKey('زعفران نيم‌مثقالي')).toBe(key);
    expect(productKey('زعفرانِ نیم‌مثقالی')).toBe(key);
    expect(productKey('دارچين لوله‌اي')).toBe(productKey('دارچین لوله‌ای'));
  });

  it('counts responses per product, shows the most common spelling, ignores non-answers from themes.json', () => {
    const rows = [
      row(9, { missingProduct: 'زعفران نیم‌مثقالی' }),
      row(9, { missingProduct: 'زعفران نیم مثقالی، دارچین' }),
      row(9, { missingProduct: 'نه' }),
      row(9, { missingProduct: 'زعفران نیم‌مثقالی و زعفران نیم‌مثقالی' }), // twice in one answer: counted once
      row(9, { missingProduct: 'هیچی، ممنون' }),
      row(9, { missingProduct: 'نمیدونم' }),
      row(9),
    ];
    const { answered, products } = requestedProducts(rows, themesFile.productStopwords);
    expect(products).toEqual([
      { key: productKey('زعفران نیم‌مثقالی'), label: 'زعفران نیم‌مثقالی', count: 3 },
      { key: productKey('دارچین'), label: 'دارچین', count: 1 },
    ]);
    expect(answered).toBe(3);
  });

  it('countTexts drops bare numbers and blanks', () => {
    expect(countTexts([['۱۲۳', ' ', 'هل']])).toEqual([{ key: 'هل', label: 'هل', count: 1 }]);
  });
});

describe('call summary (spec §6.15, D105)', () => {
  const rows = [
    row(2, { followupAnswers: { order_channel: 'wa', problem_trust: 4, top_product: 'زعفران' } }),
    row(3, { followupAnswers: { order_channel: 'wa', shipping_info: 'no', problem_trust: 2, top_product: 'زعفران ', bigger_order: 'ارسال رایگان' } }),
    row(5, { followupAnswers: { order_channel: 'call' } }),
    row(6), // no call answers yet
  ];

  it('choice → distribution, scale → mean and counts, text → grouped answers', () => {
    const s = callSummary(rows, survey.followup.questions);
    expect(s.calls).toBe(3);
    const by = Object.fromEntries(s.items.map((i) => [i.id, i]));
    expect(by.order_channel).toMatchObject({ type: 'choice', answered: 3 });
    const channel = by.order_channel as Extract<(typeof s.items)[number], { type: 'choice' }>;
    expect(channel.options.filter((o) => o.count).map((o) => [o.id, o.count])).toEqual([['wa', 2], ['call', 1]]);
    expect(by.problem_trust).toMatchObject({ type: 'scale', answered: 2, mean: 3, min: 1, max: 5 });
    expect(by.top_product).toMatchObject({ type: 'text', answered: 2, answers: [{ label: 'زعفران', count: 2 }] });
    expect(by.bigger_order).toMatchObject({ answered: 1 });
    expect(by.shipping_info).toMatchObject({ answered: 1 });
  });

  it('a question added to config shows up without code changes', () => {
    const extra: FollowupQuestion = { id: 'visit', type: 'choice', label: 'ویزیت حضوری می‌خواید؟', options: [{ id: 'y', label: 'بله' }] };
    const s = callSummary(rows, [...survey.followup.questions, extra]);
    expect(s.items.at(-1)).toMatchObject({ id: 'visit', answered: 0, options: [{ id: 'y', count: 0, share: null }] });
  });
});

describe('funnel drop-outs (D106)', () => {
  const ev = (sessionId: string, type: string, nps: number | null = null): EventLite => ({ sessionId, type, nps, src: 'sms', day: '2026-12-13' });
  it('the last score of sessions that chose one but never submitted, overall and by the last page finished', () => {
    const events = [
      ev('s1', 'view'), ev('s1', 'nps_selected', 3),
      ev('s2', 'view'), ev('s2', 'nps_selected', 8), ev('s2', 'page3_done'),
      ev('s3', 'nps_selected', 10), ev('s3', 'page3_done'), ev('s3', 'page4_done'),
      ev('s4', 'nps_selected', 9), ev('s4', 'page3_done'), ev('s4', 'page4_done'), ev('s4', 'submitted'),
      ev('s5', 'view'),
    ];
    const d = dropouts(events);
    expect(d).toMatchObject({ n: 3, mean: 7, nps: 0 });
    expect(d.byStep).toEqual([
      { key: 'nps_selected', n: 1, mean: 3 },
      { key: 'page3_done', n: 1, mean: 8 },
      { key: 'page4_done', n: 1, mean: 10 },
    ]);
    expect(dropouts([])).toMatchObject({ n: 0, mean: null, nps: null });
  });
});
