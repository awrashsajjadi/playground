// Dashboard analytics — pure functions over plain rows (no I/O). With a few thousand rows at most,
// computing in TypeScript is simpler to read and test than SQL aggregation.
import type { Ratings } from './answers.ts';
import { tehranDayKey } from './date.ts';
import type { FollowupAnswers } from './followup.ts';
import { npsFromCounts, type Category, type NpsSummary } from './nps.ts';
import { normalizeFa } from './themes.ts';

export interface Row {
  id: number;
  mobile: string;
  nps: number;
  category: Category;
  /** Question 2. */
  reason: string | null;
  ratings: Ratings;
  /** Question 8 option ids ([] when skipped). */
  lastOrder: string[];
  heardFrom: string | null;
  /** «آخرین خرید» option id (D167). */
  lastPurchase: string | null;
  /** «چرا این مدت طولانی از ما خرید نکردی؟!», only with six months or more. */
  lapsedReason: string | null;
  missingProduct: string | null;
  /** Question 11. */
  freeComment: string | null;
  contactOk: boolean;
  src: string;
  rep: string | null;
  durationMs: number | null;
  createdAt: string;
  day: string;
  followupStatus: string;
  followupNote: string | null;
  followupBy: string | null;
  followupAt: string | null;
  followupAnswers: FollowupAnswers;
  themes: string[];
  featured: boolean;
  customerId: number | null;
  name: string | null;
  company: string | null;
  city: string | null;
  province: string | null;
  customerType: string | null;
  tier: string | null;
  salesRep: string | null;
}

export interface CustomerLite {
  city: string | null;
  customerType: string | null;
  tier: string | null;
  salesRep: string | null;
}

export interface EventLite {
  sessionId: string;
  type: string;
  /** The score on `nps_selected` events. */
  nps: number | null;
  src: string;
  day: string;
}

export interface Filters {
  from: string | null;
  to: string | null;
  src: string | null;
  city: string | null;
  type: string | null;
  tier: string | null;
  rep: string | null;
  matchedOnly: boolean;
}

export const EMPTY_FILTERS: Filters = {
  from: null, to: null, src: null, city: null, type: null, tier: null, rep: null, matchedOnly: false,
};

export const LOW_SAMPLE = 10;
export const OVERDUE_MS = 48 * 3600_000;

/** The assigned rep of a matched customer, otherwise the rep code from the link. */
export function effectiveRep(row: Pick<Row, 'salesRep' | 'rep'>): string | null {
  return row.salesRep ?? row.rep ?? null;
}

export function toDayKey(iso: string): string {
  return tehranDayKey(iso);
}

export function filterRows(rows: readonly Row[], f: Filters): Row[] {
  return rows.filter(
    (r) =>
      (!f.from || r.day >= f.from) &&
      (!f.to || r.day <= f.to) &&
      (!f.src || r.src === f.src) &&
      (!f.city || r.city === f.city) &&
      (!f.type || r.customerType === f.type) &&
      (!f.tier || r.tier === f.tier) &&
      (!f.rep || effectiveRep(r) === f.rep) &&
      (!f.matchedOnly || r.customerId !== null),
  );
}

/** Denominator for the response rate: customers in the list that match the customer-level filters. */
export function filterCustomers(customers: readonly CustomerLite[], f: Filters): CustomerLite[] {
  return customers.filter(
    (c) =>
      (!f.city || c.city === f.city) &&
      (!f.type || c.customerType === f.type) &&
      (!f.tier || c.tier === f.tier) &&
      (!f.rep || c.salesRep === f.rep),
  );
}

/** Funnel events carry no customer data, so only the date range and channel apply. */
export function filterEvents(events: readonly EventLite[], f: Filters): EventLite[] {
  return events.filter((e) => (!f.from || e.day >= f.from) && (!f.to || e.day <= f.to) && (!f.src || e.src === f.src));
}

export function summarize(rows: readonly Row[]): NpsSummary {
  let p = 0;
  let pa = 0;
  let d = 0;
  let sum = 0;
  for (const r of rows) {
    if (r.category === 'promoter') p++;
    else if (r.category === 'passive') pa++;
    else d++;
    sum += r.nps;
  }
  return npsFromCounts(p, pa, d, sum);
}

export function histogram(rows: readonly Row[]): number[] {
  const counts = Array.from({ length: 11 }, () => 0);
  for (const r of rows) counts[r.nps] = (counts[r.nps] ?? 0) + 1;
  return counts;
}

export interface DailyPoint {
  day: string;
  count: number;
  /** NPS of everything received up to and including this day; null before the first response. */
  cumulativeNps: number | null;
}

export function daily(rows: readonly Row[], days: readonly string[]): DailyPoint[] {
  const byDay = new Map<string, Row[]>();
  for (const r of rows) {
    const list = byDay.get(r.day);
    if (list) list.push(r);
    else byDay.set(r.day, [r]);
  }
  let p = 0;
  let pa = 0;
  let d = 0;
  return days.map((day) => {
    const list = byDay.get(day) ?? [];
    for (const r of list) {
      if (r.category === 'promoter') p++;
      else if (r.category === 'passive') pa++;
      else d++;
    }
    return { day, count: list.length, cumulativeNps: npsFromCounts(p, pa, d).nps };
  });
}

export interface SegmentRow {
  key: string;
  label: string;
  n: number;
  nps: number | null;
  moe: number | null;
  pctPromoters: number | null;
  pctDetractors: number | null;
  lowSample: boolean;
}

export const UNKNOWN_KEY = '__unknown__';

/** NPS of one group of rows; under 10 answers it is flagged «نمونه کم» (spec §6.10). */
export function segmentRow(key: string, label: string, list: readonly Row[]): SegmentRow {
  const s = summarize(list);
  return {
    key,
    label,
    n: s.n,
    nps: s.nps,
    moe: s.moe,
    pctPromoters: s.pctPromoters,
    pctDetractors: s.pctDetractors,
    lowSample: s.n < LOW_SAMPLE,
  };
}

/** NPS per group. Rows without a value go to one «نامشخص» bucket. Largest groups first. */
export function groupNps(
  rows: readonly Row[],
  keyOf: (r: Row) => string | null,
  labelOf: (key: string) => string = (k) => k,
): SegmentRow[] {
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const key = keyOf(r) ?? UNKNOWN_KEY;
    const list = groups.get(key);
    if (list) list.push(r);
    else groups.set(key, [r]);
  }
  return [...groups.entries()]
    .map(([key, list]) => segmentRow(key, key === UNKNOWN_KEY ? 'نامشخص' : labelOf(key), list))
    .sort((a, b) => (a.key === UNKNOWN_KEY ? 1 : 0) - (b.key === UNKNOWN_KEY ? 1 : 0) || b.n - a.n || a.label.localeCompare(b.label, 'fa'));
}

export const FUNNEL_KEYS = ['view', 'started', 'page2_done', 'nps_selected', 'page3_done', 'page4_done', 'submitted'] as const;

export interface FunnelStep {
  key: (typeof FUNNEL_KEYS)[number];
  count: number;
  /** Share of the first step (views). */
  ofFirst: number | null;
  /** Share lost since the previous step. */
  dropFromPrev: number | null;
}

export function funnel(events: readonly EventLite[]): FunnelStep[] {
  const keys = FUNNEL_KEYS;
  const sessions = new Map<string, Set<string>>(keys.map((k) => [k, new Set<string>()]));
  for (const e of events) sessions.get(e.type)?.add(e.sessionId);
  const counts = keys.map((k) => sessions.get(k)?.size ?? 0);
  const first = counts[0] ?? 0;
  return keys.map((key, i) => {
    const count = counts[i] ?? 0;
    const prev = i === 0 ? null : (counts[i - 1] ?? 0);
    return {
      key,
      count,
      ofFirst: first > 0 ? count / first : null,
      dropFromPrev: prev ? 1 - count / prev : null,
    };
  });
}

export interface ThemeStat {
  id: string;
  label: string;
  promoter: number;
  passive: number;
  detractor: number;
  total: number;
}

export function themeBreakdown(rows: readonly Row[], themes: readonly { id: string; label: string }[]): ThemeStat[] {
  return themes
    .map((t) => {
      const stat = { id: t.id, label: t.label, promoter: 0, passive: 0, detractor: 0, total: 0 };
      for (const r of rows) {
        if (!r.themes.includes(t.id)) continue;
        stat[r.category]++;
        stat.total++;
      }
      return stat;
    })
    .filter((t) => t.total > 0)
    .sort((a, b) => b.total - a.total);
}

/** The text a response is quoted by: question 2 if it says something, otherwise question 11. */
export function quoteText(r: Pick<Row, 'reason' | 'freeComment'>): string | null {
  return [r.reason, r.freeComment].find((t): t is string => !!t && normalizeFa(t).length >= 12) ?? null;
}

/** Featured quotes first (newest first), then the longest texts, alternating detractor/promoter. Identical texts once. */
export function selectQuotes(rows: readonly Row[], limit = 10): (Row & { quote: string })[] {
  const seen = new Set<string>();
  const usable: (Row & { quote: string })[] = [];
  // Starred rows go first, so when two responses say the same thing the starred one is the copy that is kept.
  for (const r of [...rows].sort((a, b) => Number(b.featured) - Number(a.featured))) {
    const quote = quoteText(r);
    const key = quote ? normalizeFa(quote) : '';
    if (!quote || seen.has(key)) continue;
    seen.add(key);
    usable.push({ ...r, quote });
  }
  const featured = usable.filter((r) => r.featured).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const picked = featured.slice(0, limit);
  const byLength = (cat: Category) =>
    usable
      .filter((r) => !r.featured && r.category === cat)
      .sort((a, b) => b.quote.length - a.quote.length || a.id - b.id);
  const pools = [byLength('detractor'), byLength('promoter'), byLength('passive')];
  let turn = 0;
  while (picked.length < limit && pools.some((p) => p.length > 0)) {
    const pool = pools[turn % 2 === 0 ? 0 : 1]?.length ? pools[turn % 2 === 0 ? 0 : 1] : pools.find((p) => p.length > 0);
    const next = pool?.shift();
    if (next) picked.push(next);
    turn++;
  }
  return picked;
}

const TIER_ORDER: Record<string, number> = { A: 0, B: 1, C: 2 };

/**
 * The call queue: every response that entered follow-up (D104). Open calls first; within them detractors,
 * then tier A, then the oldest (spec §6.14).
 */
export function followupList(rows: readonly Row[], nowMs: number) {
  return rows
    .filter((r) => r.followupStatus !== 'none')
    .map((r) => ({ ...r, overdue: r.followupStatus === 'todo' && nowMs - Date.parse(r.createdAt) > OVERDUE_MS }))
    .sort(
      (a, b) =>
        Number(b.followupStatus === 'todo') - Number(a.followupStatus === 'todo') ||
        Number(b.category === 'detractor') - Number(a.category === 'detractor') ||
        (TIER_ORDER[a.tier ?? ''] ?? 3) - (TIER_ORDER[b.tier ?? ''] ?? 3) ||
        a.createdAt.localeCompare(b.createdAt),
    );
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? (sorted[mid] ?? null) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

/** Campaign days (Tehran calendar) plus any day that has data, capped to 62 days. */
export function campaignDays(opensAt: Date, closesAt: Date, dataDays: Iterable<string>): string[] {
  const set = new Set<string>();
  for (let t = opensAt.getTime(); t <= closesAt.getTime() + 1; t += 86_400_000) set.add(tehranDayKey(new Date(t)));
  set.add(tehranDayKey(closesAt));
  for (const d of dataDays) set.add(d);
  return [...set].sort().slice(-62);
}
