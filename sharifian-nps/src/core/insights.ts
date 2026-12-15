// Phase 3 analyses (spec §6): CSAT and shipping KPIs, the five factors, the importance–performance matrix,
// shipping and payment, requested products, the call summary and funnel drop-outs. Pure functions over the
// same rows as analytics.ts. Definitions: docs/phase-0-v2.md §8 and decisions D105–D111.
import { RATING_KEYS, type RatingKey } from './answers.ts';
import { LOW_SAMPLE, segmentRow, UNKNOWN_KEY, type EventLite, type Row, type SegmentRow } from './analytics.ts';
import type { FollowupQuestion } from './followup.ts';
import { CATEGORIES, categorize, npsFromCounts, type Category } from './nps.ts';
import { normalizeFa } from './themes.ts';

// ───────────────────────── statistics ─────────────────────────

/** 1-based ranks; tied values share the mean of their positions («rank 2.5» for a tie at places 2 and 3). */
export function ranks(values: readonly number[]): number[] {
  const order = values.map((value, index) => ({ value, index })).sort((a, b) => a.value - b.value);
  const out: number[] = new Array<number>(values.length).fill(0);
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && order[j + 1]!.value === order[i]!.value) j++;
    const rank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) out[order[k]!.index] = rank;
    i = j + 1;
  }
  return out;
}

/** Pearson correlation; null when either side is constant (no variation, no correlation). */
export function pearson(xs: readonly number[], ys: readonly number[]): number | null {
  const n = xs.length;
  if (n === 0 || n !== ys.length) return null;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i]! - mx;
    const dy = ys[i]! - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  if (sxx === 0 || syy === 0) return null;
  return Math.max(-1, Math.min(1, sxy / Math.sqrt(sxx * syy)));
}

/** Fewer pairs than this and no correlation is reported (D107). */
export const MIN_PAIRS = 5;

/** Spearman's rho: Pearson on average ranks. null with fewer than 5 pairs or a constant side (D107). */
export function spearman(xs: readonly number[], ys: readonly number[]): number | null {
  if (xs.length !== ys.length) throw new Error('spearman: xs and ys must be the same length');
  if (xs.length < MIN_PAIRS) return null;
  return pearson(ranks(xs), ranks(ys));
}

const mean = (values: readonly number[]): number | null =>
  values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;

// ───────────────────────── importance–performance (§6.7) ─────────────────────────

export type Quadrant = 'urgent' | 'strength' | 'deprioritise' | 'overinvested';

/**
 * Quadrant of a factor around the midlines. A value equal to a midline counts as "high", so no point is ever
 * left without a quadrant (D107).
 */
export function quadrant(performance: number, importance: number, midX: number, midY: number): Quadrant {
  const important = importance >= midY;
  const performing = performance >= midX;
  if (important) return performing ? 'strength' : 'urgent';
  return performing ? 'overinvested' : 'deprioritise';
}

export interface FactorStat {
  key: RatingKey;
  label: string;
  /** Responses that rated this factor (every response also has an NPS, so this is the number of pairs too). */
  n: number;
  /** Performance: mean rating 1–5. */
  mean: number | null;
  byCategory: Record<Category, { n: number; mean: number | null }>;
  /** Importance: Spearman correlation between this rating and the NPS score. */
  importance: number | null;
}

export function factorStats(rows: readonly Row[], labelOf: (key: RatingKey) => string): FactorStat[] {
  return RATING_KEYS.map((key) => {
    const rated = rows.filter((r) => r.ratings[key] !== null);
    const values = rated.map((r) => r.ratings[key] as number);
    const byCategory = Object.fromEntries(
      CATEGORIES.map((cat) => {
        const list = rated.filter((r) => r.category === cat).map((r) => r.ratings[key] as number);
        return [cat, { n: list.length, mean: mean(list) }];
      }),
    ) as Record<Category, { n: number; mean: number | null }>;
    return {
      key,
      label: labelOf(key),
      n: rated.length,
      mean: mean(values),
      byCategory,
      importance: spearman(values, rated.map((r) => r.nps)),
    };
  });
}

/** Under this many pairs the matrix carries the spec's low-sample warning (§6.7). */
export const MATRIX_MIN_N = 30;

export interface MatrixPoint extends FactorStat {
  mean: number;
  importance: number;
  quadrant: Quadrant;
}

export interface Matrix {
  points: MatrixPoint[];
  /** Midlines: the mean performance and the mean importance of the plotted factors (spec §6.7). */
  midX: number | null;
  midY: number | null;
  /** Factors left out because their importance could not be computed (too few pairs, or no variation). */
  excluded: FactorStat[];
  /** The smallest number of pairs behind a plotted factor. */
  minN: number;
  lowSample: boolean;
}

export function importancePerformance(stats: readonly FactorStat[]): Matrix {
  const plotted = stats.filter((s): s is FactorStat & { mean: number; importance: number } => s.mean !== null && s.importance !== null);
  const midX = mean(plotted.map((s) => s.mean));
  const midY = mean(plotted.map((s) => s.importance));
  const points = plotted.map((s) => ({ ...s, quadrant: quadrant(s.mean, s.importance, midX ?? 0, midY ?? 0) }));
  const minN = points.length ? Math.min(...points.map((p) => p.n)) : 0;
  return {
    points,
    midX,
    midY,
    excluded: stats.filter((s) => s.mean === null || s.importance === null),
    minN,
    lowSample: minN < MATRIX_MIN_N,
  };
}

/**
 * The factors the printed report calls «اولویت فوری» (D108): importance rank (most important = 1) plus weakness
 * rank (weakest = 1); the lowest sums first. Always `count` factors when that many could be plotted.
 */
export function priorities(points: readonly MatrixPoint[], count = 3): (MatrixPoint & { score: number })[] {
  const byImportance = [...points].sort((a, b) => b.importance - a.importance);
  const byWeakness = [...points].sort((a, b) => a.mean - b.mean);
  return points
    .map((p) => ({ ...p, score: byImportance.indexOf(p) + 1 + byWeakness.indexOf(p) + 1 }))
    .sort((a, b) => a.score - b.score || b.importance - a.importance || a.mean - b.mean)
    .slice(0, count);
}

// ───────────────────────── KPI cards (§6 row 1) ─────────────────────────

/** Overall CSAT: the mean of every 1–5 rating given (empty ratings ignored). */
export function csat(rows: readonly Row[]): { mean: number | null; ratings: number; responses: number } {
  const values: number[] = [];
  let responses = 0;
  for (const r of rows) {
    const given = RATING_KEYS.map((k) => r.ratings[k]).filter((v): v is number => v !== null);
    if (given.length) responses++;
    values.push(...given);
  }
  return { mean: mean(values), ratings: values.length, responses };
}

export const ON_TIME_ID = 'on_time_ok';

const hasProblem = (r: Row) => r.lastOrder.some((id) => id !== ON_TIME_ID);

/** Share of question-8 answers with any option except «سالم و به‌موقع». Denominator: who answered it (D109). */
export function shippingProblemRate(rows: readonly Row[]): { rate: number | null; problems: number; answered: number } {
  const answered = rows.filter((r) => r.lastOrder.length > 0);
  const problems = answered.filter(hasProblem).length;
  return { rate: answered.length ? problems / answered.length : null, problems, answered: answered.length };
}

// ───────────────────────── shipping (§6.8, D110) ─────────────────────────

export interface OptionCount {
  id: string;
  label: string;
  count: number;
  /** Share of those who answered the question (multi-select shares can add up to more than 100%). */
  share: number | null;
}

export interface Option {
  id: string;
  label: string;
}

export const SHIPPING_GROUP_OK = 'only_ok';
export const SHIPPING_GROUP_PROBLEM = 'any_problem';

export function shippingAnalysis(rows: readonly Row[], options: readonly Option[]) {
  const answered = rows.filter((r) => r.lastOrder.length > 0);
  const distribution: OptionCount[] = options.map((o) => {
    const count = answered.filter((r) => r.lastOrder.includes(o.id)).length;
    return { id: o.id, label: o.label, count, share: answered.length ? count / answered.length : null };
  });
  // Groups overlap (multi-select), so they are shown side by side, never stacked.
  const groups: SegmentRow[] = [
    segmentRow(SHIPPING_GROUP_OK, 'فقط «سالم و به‌موقع»', answered.filter((r) => !hasProblem(r))),
    segmentRow(SHIPPING_GROUP_PROBLEM, 'هر مشکلی در ارسال', answered.filter(hasProblem)),
    ...options
      .filter((o) => o.id !== ON_TIME_ID)
      .map((o) => segmentRow(o.id, o.label, answered.filter((r) => r.lastOrder.includes(o.id)))),
  ];
  return { answered: answered.length, distribution, groups };
}

// ───────────────────────── «از کجا با ما آشنا شدید؟» (D157) ─────────────────────────

/** One answer per respondent: how many chose each source, and the NPS of each source's group. */
export function heardFromAnalysis(rows: readonly Row[], options: readonly Option[]) {
  return choiceAnalysis(rows, (r) => r.heardFrom, options);
}

/** A single-choice question: how many chose each option (share of who answered) and each group's NPS. */
export function choiceAnalysis(rows: readonly Row[], valueOf: (r: Row) => string | null, options: readonly Option[]) {
  const answered = rows.filter((r) => {
    const v = valueOf(r);
    return v !== null && options.some((o) => o.id === v);
  });
  const distribution: OptionCount[] = options.map((o) => {
    const count = answered.filter((r) => valueOf(r) === o.id).length;
    return { id: o.id, label: o.label, count, share: answered.length ? count / answered.length : null };
  });
  const groups = options.map((o) => segmentRow(o.id, o.label, answered.filter((r) => valueOf(r) === o.id)));
  return { answered: answered.length, distribution, groups };
}

// ───────────────────────── «آخرین خرید» (D167) ─────────────────────────

/**
 * When each respondent last bought, the NPS of each group, and the share who have not bought for six months or
 * more ("lapsed") with their answers to «چرا…؟», newest first.
 */
export function lastPurchaseAnalysis(rows: readonly Row[], options: readonly Option[], lapsedIds: readonly string[]) {
  const base = choiceAnalysis(rows, (r) => r.lastPurchase, options);
  const lapsedRows = rows.filter((r) => r.lastPurchase !== null && lapsedIds.includes(r.lastPurchase));
  return {
    ...base,
    lapsed: lapsedRows.length,
    lapsedShare: base.answered ? lapsedRows.length / base.answered : null,
    lapsedNps: segmentRow('lapsed', 'شش ماه یا بیشتر', lapsedRows).nps,
    reasons: lapsedRows
      .filter((r) => r.lapsedReason)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
  };
}

// ───────────────────────── requested products (§6.12, D111) ─────────────────────────

/** Splits a question-10 answer into products at «،» «؛» «,» «;» «/» «+» newlines and the word «و». */
export function splitProducts(text: string): string[] {
  return text
    .replace(/(^|[\s‌])و(?=[\s‌]|$)/g, '$1\n')
    .split(/[،؛,;/+\n]+/)
    .map((part) => part.replace(/^[\s‌.\-–—_*•:«»"'()]+|[\s‌.\-–—_*•:«»"'()!؟?]+$/g, '').trim())
    .filter((part) => part.length > 0);
}

/** Grouping key: Persian-normalised, without spaces, so «نیم‌مثقالی», «نیم مثقالی» and «نیممثقالی» are one product. */
export function productKey(name: string): string {
  return normalizeFa(name).replace(/\s+/g, '');
}

export interface TextCount {
  key: string;
  /** The spelling used most often (ties: the first one seen). */
  label: string;
  /** Responses that mention it (a response counts once per item). */
  count: number;
}

/** Counts texts by `productKey`, shows the most common spelling, drops stop-words, sorts by count. */
export function countTexts(texts: readonly (readonly string[])[], stopwords: readonly string[] = []): TextCount[] {
  const stop = new Set(stopwords.map(productKey));
  const groups = new Map<string, { count: number; spellings: Map<string, number> }>();
  for (const items of texts) {
    const seen = new Set<string>();
    for (const item of items) {
      const key = productKey(item);
      if (!key || stop.has(key) || /^\d+$/.test(key) || seen.has(key)) continue;
      seen.add(key);
      const group = groups.get(key) ?? { count: 0, spellings: new Map<string, number>() };
      group.count++;
      group.spellings.set(item, (group.spellings.get(item) ?? 0) + 1);
      groups.set(key, group);
    }
  }
  return [...groups.entries()]
    .map(([key, g]) => {
      let label = '';
      let best = 0;
      for (const [spelling, n] of g.spellings) {
        if (n > best) {
          best = n;
          label = spelling;
        }
      }
      return { key, label, count: g.count };
    })
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'fa'));
}

export function requestedProducts(rows: readonly Row[], stopwords: readonly string[]): { answered: number; products: TextCount[] } {
  const texts = rows.filter((r) => r.missingProduct).map((r) => splitProducts(r.missingProduct ?? ''));
  const products = countTexts(texts, stopwords);
  const stop = new Set(stopwords.map(productKey));
  // "Answered" means it named at least one product: «نه» and the like are not answers here.
  const answered = texts.filter((items) => items.some((i) => productKey(i) && !stop.has(productKey(i)))).length;
  return { answered, products };
}

// ───────────────────────── call summary (§6.15, D105) ─────────────────────────

export type CallSummaryItem =
  | { id: string; type: 'choice'; label: string; answered: number; options: OptionCount[] }
  | {
      id: string;
      type: 'scale';
      label: string;
      answered: number;
      mean: number | null;
      min: number;
      max: number;
      counts: { value: number; count: number }[];
    }
  | { id: string; type: 'text'; label: string; answered: number; answers: TextCount[] };

/** Built from the call-form questions in config, so a question added there shows up here too (D105). */
export function callSummary(rows: readonly Row[], questions: readonly FollowupQuestion[]): { calls: number; items: CallSummaryItem[] } {
  const withAnswers = rows.filter((r) => Object.keys(r.followupAnswers).length > 0);
  const items = questions.map((q): CallSummaryItem => {
    const values = withAnswers.map((r) => r.followupAnswers[q.id]).filter((v) => v !== undefined && v !== '');
    if (q.type === 'choice') {
      const options = q.options.map((o) => {
        const count = values.filter((v) => v === o.id).length;
        return { id: o.id, label: o.label, count, share: values.length ? count / values.length : null };
      });
      return { id: q.id, type: 'choice', label: q.label, answered: values.length, options };
    }
    if (q.type === 'scale') {
      const numbers = values.filter((v): v is number => typeof v === 'number' && v >= q.min && v <= q.max);
      const counts = [];
      for (let v = q.min; v <= q.max; v++) counts.push({ value: v, count: numbers.filter((x) => x === v).length });
      return { id: q.id, type: 'scale', label: q.label, answered: numbers.length, mean: mean(numbers), min: q.min, max: q.max, counts };
    }
    const texts = values.filter((v): v is string => typeof v === 'string');
    return { id: q.id, type: 'text', label: q.label, answered: texts.length, answers: countTexts(texts.map((t) => [t.trim()])) };
  });
  return { calls: withAnswers.length, items };
}

// ───────────────────────── funnel drop-outs (§6.5, D106) ─────────────────────────

/** Steps after the score (page 3 since D157): chose a score, finished page 3, finished page 4. */
export const DROPOUT_STEPS = ['nps_selected', 'page3_done', 'page4_done'] as const;
export type DropoutStep = (typeof DROPOUT_STEPS)[number];

export interface DropoutStats {
  /** Sessions that chose a score but never submitted. */
  n: number;
  /** Their mean score 0–10 (the last score each one chose), apart from the main NPS. */
  mean: number | null;
  /** Their NPS, for comparison with respondents. */
  nps: number | null;
  /** Split by the furthest page each one finished before leaving. */
  byStep: { key: DropoutStep; n: number; mean: number | null }[];
}

export function dropouts(events: readonly EventLite[]): DropoutStats {
  const sessions = new Map<string, { types: Set<string>; nps: number | null }>();
  for (const e of events) {
    const s = sessions.get(e.sessionId) ?? { types: new Set<string>(), nps: null };
    s.types.add(e.type);
    if (e.type === 'nps_selected' && e.nps !== null) s.nps = e.nps;
    sessions.set(e.sessionId, s);
  }
  const left = [...sessions.values()].filter((s) => s.types.has('nps_selected') && s.nps !== null && !s.types.has('submitted'));
  const lastStep = (s: { types: Set<string> }): DropoutStep =>
    s.types.has('page4_done') ? 'page4_done' : s.types.has('page3_done') ? 'page3_done' : 'nps_selected';
  const scores = left.map((s) => s.nps as number);
  let p = 0;
  let pa = 0;
  let d = 0;
  for (const score of scores) {
    const cat = categorize(score);
    if (cat === 'promoter') p++;
    else if (cat === 'passive') pa++;
    else d++;
  }
  return {
    n: left.length,
    mean: mean(scores),
    nps: npsFromCounts(p, pa, d).nps,
    byStep: DROPOUT_STEPS.map((key) => {
      const list = left.filter((s) => lastStep(s) === key).map((s) => s.nps as number);
      return { key, n: list.length, mean: mean(list) };
    }),
  };
}
