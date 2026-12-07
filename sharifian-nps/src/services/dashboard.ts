// Builds the dashboard / report view-model: one read of the data, filters, then pure analytics.
import {
  campaignDays, daily, filterCustomers, filterEvents, filterRows, followupList, funnel, groupNps,
  histogram, median, selectQuotes, summarize, themeBreakdown, toDayKey, type Filters, type Row,
} from '../core/analytics.ts';
import { RATING_KEYS, type Ratings } from '../core/answers.ts';
import { matrixView, ratingPct } from '../core/charts.ts';
import { faDayMonth, faFullDateTime, faNumericDate, faWeekdayDate } from '../core/date.ts';
import { faDigits } from '../core/fa.ts';
import { parseAnswers } from '../core/followup.ts';
import {
  callSummary, csat, dropouts, factorStats, importancePerformance, MATRIX_MIN_N, priorities, requestedProducts,
  shareBreakdown, shippingAnalysis, shippingProblemRate,
} from '../core/insights.ts';
import { CATEGORY_LABELS, LOW_IMPORTANCE_SAMPLE, QUADRANT_LABELS } from '../core/labels.ts';
import { CATEGORIES, type Category } from '../core/nps.ts';
import type { AppContext } from '../context.ts';
import type { ResponseRow } from '../db/repo.ts';

/** Chart colors — validated with the dataviz palette checks (CVD + normal-vision + contrast on white). */
export const CHART_COLORS = {
  detractor: '#e06a3f',
  passive: '#8c877e',
  promoter: '#1f6f3a',
  series: '#1f6f3a',
  funnel: ['#a6cfb1', '#7fb58f', '#4f9a66', '#2b7a44', '#155c2e'],
  grid: '#ebe6dd',
  axis: '#cfc8bc',
  text: '#1c1917',
  muted: '#6f6a63',
} as const;

/**
 * Question 9 options in the colors of the NPS categories, which share its order from good to bad:
 * «کاملاً» green, «تا حدی» gray, «بیشتر انعطاف لازم داره» orange. Already validated as a set (D140).
 */
export const PAYMENT_COLORS: Record<string, string> = {
  full: CHART_COLORS.promoter,
  partial: CHART_COLORS.passive,
  needs_flex: CHART_COLORS.detractor,
};

/** Text on those fills: white only clears WCAG AA on the green; the gray and orange take dark text. */
export const PAYMENT_INK: Record<string, string> = {
  full: '#ffffff',
  partial: CHART_COLORS.text,
  needs_flex: CHART_COLORS.text,
};

/** How each drop-out step reads under the funnel: the furthest page the visitor finished. */
export const DROPOUT_LABELS: Record<string, string> = {
  nps_selected: 'فقط امتیاز داد',
  page2_done: 'تا صفحه‌ی ۲',
  page3_done: 'تا صفحه‌ی ۳',
};

/** Requested products shown before the «بقیه» fold. */
export const PRODUCTS_SHOWN = 15;

export const FUNNEL_LABELS: Record<string, string> = {
  view: 'بازدید',
  nps_selected: 'انتخاب امتیاز',
  page2_done: 'رد شدن از صفحه‌ی ۲',
  page3_done: 'رد شدن از صفحه‌ی ۳',
  submitted: 'ثبت نهایی',
};

const TIERS = ['A', 'B', 'C'];

function toRow(r: ResponseRow): Row {
  const parse = (json: string) => {
    try {
      const v = JSON.parse(json) as unknown;
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  };
  const ratings = Object.fromEntries(RATING_KEYS.map((k) => [k, r[k]])) as Ratings;
  return {
    id: r.id,
    mobile: r.mobile,
    nps: r.nps,
    category: r.category,
    reason: r.reason,
    ratings,
    lastOrder: parse(r.last_order ?? '[]'),
    paymentFit: r.payment_fit,
    missingProduct: r.missing_product,
    freeComment: r.free_comment,
    contactOk: r.contact_ok === 1,
    src: r.src,
    rep: r.rep,
    durationMs: r.duration_ms,
    createdAt: r.created_at,
    day: toDayKey(r.created_at),
    followupStatus: r.followup_status,
    followupNote: r.followup_note,
    followupBy: r.followup_by,
    followupAt: r.followup_at,
    followupAnswers: parseAnswers(r.followup_answers),
    themes: parse(r.theme_tags),
    featured: r.featured === 1,
    customerId: r.customer_id,
    name: r.name,
    company: r.company,
    city: r.city,
    province: r.province,
    customerType: r.customer_type,
    tier: r.value_tier,
    salesRep: r.sales_rep,
  };
}

const uniqSorted = (values: Iterable<string | null>) =>
  [...new Set([...values].filter((v): v is string => !!v))].sort((a, b) => a.localeCompare(b, 'fa'));

export function loadDashboard(ctx: AppContext, query: Record<string, unknown>) {
  const { config, repo } = ctx;
  const now = ctx.now();
  const survey = config.survey;

  const all = repo.responsesForExport().map(toRow);
  const customers = repo.customersLite().map((c) => ({
    city: c.city, customerType: c.customer_type, tier: c.value_tier, salesRep: c.sales_rep,
  }));
  const events = repo.events().map((e) => ({
    sessionId: e.session_id, type: e.type, nps: e.nps, src: e.src, day: toDayKey(e.created_at),
  }));

  // Filter options come from the data (and config), so a value can never be invented in the URL.
  const days = campaignDays(config.opensAt, config.closesAt, all.map((r) => r.day));
  const repLabel = (code: string) => (survey.reps[code] ? `${survey.reps[code]} (${code})` : code);
  const options = {
    days: days.map((key) => ({ key, label: faWeekdayDate(`${key}T12:00:00+03:30`) })),
    channels: Object.entries(survey.channels).map(([key, label]) => ({ key, label })),
    cities: uniqSorted(customers.map((c) => c.city)),
    types: uniqSorted(customers.map((c) => c.customerType)),
    tiers: TIERS,
    reps: uniqSorted([...customers.map((c) => c.salesRep), ...repo.responseReps(), ...Object.keys(survey.reps)]).map(
      (key) => ({ key, label: repLabel(key) }),
    ),
  };

  const pick = (value: unknown, allowed: readonly string[]) =>
    typeof value === 'string' && allowed.includes(value) ? value : null;
  const dayKeys = days;
  let from = pick(query.from, dayKeys);
  let to = pick(query.to, dayKeys);
  if (from && to && from > to) [from, to] = [to, from];
  const filters: Filters = {
    from,
    to,
    src: pick(query.src, Object.keys(survey.channels)),
    city: pick(query.city, options.cities),
    type: pick(query.type, options.types),
    tier: pick(query.tier, TIERS),
    rep: pick(query.rep, options.reps.map((r) => r.key)),
    matchedOnly: query.matched === '1',
  };
  const active = Object.entries(filters).some(([, v]) => v !== null && v !== false);

  const rows = filterRows(all, filters);
  const summary = summarize(rows);
  const customerCount = filterCustomers(customers, filters).length;
  const matched = rows.filter((r) => r.customerId !== null).length;
  const followups = followupList(rows, now.getTime());
  const durations = rows.map((r) => r.durationMs).filter((v): v is number => v !== null && v > 0);
  const shownDays = days.filter((d) => (!filters.from || d >= filters.from) && (!filters.to || d <= filters.to));
  // The cumulative line stops today: carrying it into campaign days that have not happened yet would invent data.
  const today = toDayKey(now.toISOString());
  const trend = daily(rows, shownDays).map((p) => (p.day > today ? { ...p, cumulativeNps: null } : p));
  const themes = themeBreakdown(rows, config.themes);
  const themeLabels = new Map(config.themes.map((t) => [t.id, t.label]));
  const lastOrderLabels = new Map(survey.lastOrder.options.map((o) => [o.id, o.label]));
  const paymentLabels = new Map(survey.paymentFit.options.map((o) => [o.id, o.label]));
  const describe = (r: Row) => ({
    ...r,
    categoryLabel: CATEGORY_LABELS[r.category],
    when: faNumericDate(r.createdAt),
    whenFull: faFullDateTime(r.createdAt),
    lastOrderLabels: r.lastOrder.map((id) => lastOrderLabels.get(id) ?? id),
    paymentLabel: r.paymentFit ? (paymentLabels.get(r.paymentFit) ?? r.paymentFit) : null,
    themeLabels: r.themes.map((id) => themeLabels.get(id) ?? id),
    statusLabel: survey.ui.followupStatus[r.followupStatus as keyof typeof survey.ui.followupStatus] ?? r.followupStatus,
    channel: survey.channels[r.src] ?? r.src,
    repShown: r.salesRep ?? r.rep,
  });

  const hist = histogram(rows);
  const categoryOf = (score: number): Category => (score >= 9 ? 'promoter' : score >= 7 ? 'passive' : 'detractor');

  // Row 3 — «چرا؟»
  const shortLabel = new Map(survey.ratings.items.map((i) => [i.key, i.short ?? i.label]));
  const fullLabel = new Map(survey.ratings.items.map((i) => [i.key, i.label]));
  const factors = factorStats(rows, (k) => shortLabel.get(k) ?? k);
  const matrix = importancePerformance(factors);
  const paymentIds = survey.paymentFit.options.map((o) => o.id);
  // Drawn worst first, so «بیشتر انعطاف لازم داره» sits on the right like the detractors in the NPS bar (D140).
  const paymentOrder = [...survey.paymentFit.options].reverse();
  const payment = (keyOf: (r: Row) => string | null, labelOf?: (k: string) => string, order?: readonly string[]) =>
    shareBreakdown(rows, (r) => r.paymentFit, paymentIds, keyOf, labelOf, order).map((g) => ({
      ...g,
      // Widths of the 100% bar; labels only where the segment is wide enough to hold one.
      segments: paymentOrder.map((o) => ({
        id: o.id,
        label: o.label,
        count: g.counts[o.id] ?? 0,
        share: g.shares[o.id] ?? 0,
        color: PAYMENT_COLORS[o.id] ?? CHART_COLORS.passive,
        ink: PAYMENT_INK[o.id] ?? CHART_COLORS.text,
      })),
    }));
  const products = requestedProducts(rows, config.productStopwords);
  const funnelEvents = filterEvents(events, filters);

  return {
    now,
    generatedAt: faFullDateTime(now),
    filters,
    active,
    query: new URLSearchParams(
      Object.entries({
        from: filters.from, to: filters.to, src: filters.src, city: filters.city, type: filters.type,
        tier: filters.tier, rep: filters.rep, matched: filters.matchedOnly ? '1' : null,
      }).filter((e): e is [string, string] => e[1] !== null),
    ).toString(),
    periodLabel: `${faWeekdayDate(`${shownDays[0] ?? days[0]}T12:00:00+03:30`)} تا ${faWeekdayDate(`${shownDays.at(-1) ?? days.at(-1)}T12:00:00+03:30`)}`,
    options,
    summary,
    customers: customerCount,
    matched,
    responseRate: customerCount > 0 ? matched / customerCount : null,
    todo: followups.filter((f) => f.followupStatus === 'todo').length,
    overdue: followups.filter((f) => f.overdue).length,
    medianSeconds: (() => {
      const m = median(durations);
      return m === null ? null : Math.round(m / 1000);
    })(),
    csat: csat(rows),
    shippingProblems: shippingProblemRate(rows),
    histogram: hist.map((count, score) => ({ score, count, category: categoryOf(score) })),
    trend: trend.map((p) => ({ ...p, label: faDayMonth(`${p.day}T12:00:00+03:30`) })),
    channels: groupNps(rows, (r) => r.src, (k) => survey.channels[k] ?? k),
    funnel: funnel(funnelEvents).map((s) => ({ ...s, label: FUNNEL_LABELS[s.key] ?? s.key })),
    dropouts: (() => {
      const x = dropouts(funnelEvents);
      return { ...x, byStep: x.byStep.map((b) => ({ ...b, label: DROPOUT_LABELS[b.key] ?? b.key })) };
    })(),
    factors: factors.map((f) => ({
      ...f,
      fullLabel: fullLabel.get(f.key) ?? f.label,
      barPct: f.mean === null ? 0 : ratingPct(f.mean),
      dots: CATEGORIES.filter((c) => f.byCategory[c].mean !== null).map((c) => ({
        category: c,
        label: CATEGORY_LABELS[c],
        n: f.byCategory[c].n,
        mean: f.byCategory[c].mean as number,
        pct: ratingPct(f.byCategory[c].mean as number),
      })),
    })),
    matrix: {
      ...matrix,
      minRequired: MATRIX_MIN_N,
      warning: LOW_IMPORTANCE_SAMPLE,
      view: matrixView(matrix),
      // The A4 report draws it narrower and shorter, so its labels are placed for that size.
      printView: matrixView(matrix, { width: 360, height: 230 }),
      quadrantLabels: QUADRANT_LABELS,
      priorities: priorities(matrix.points),
    },
    shipping: shippingAnalysis(rows, survey.lastOrder.options),
    payment: {
      options: paymentOrder.map((o) => ({ ...o, color: PAYMENT_COLORS[o.id] ?? CHART_COLORS.passive })),
      byTier: payment((r) => r.tier, (k) => `سطح ${k}`, TIERS),
      // The «همه» row is already the first row of the tier breakdown.
      byType: payment((r) => r.customerType).slice(1),
    },
    products: {
      ...products,
      max: products.products[0]?.count ?? 0,
      shown: products.products.slice(0, PRODUCTS_SHOWN),
      rest: products.products.slice(PRODUCTS_SHOWN),
    },
    calls: callSummary(rows, survey.followup.questions),
    themes,
    segments: [
      { id: 'city', title: 'شهر', rows: groupNps(rows, (r) => r.city) },
      { id: 'type', title: 'نوع مشتری', rows: groupNps(rows, (r) => r.customerType) },
      { id: 'tier', title: 'سطح ارزش (Tier)', rows: groupNps(rows, (r) => r.tier, (k) => `سطح ${k}`) },
      { id: 'rep', title: 'کارشناس فروش', rows: groupNps(rows, (r) => r.salesRep ?? r.rep, repLabel) },
    ],
    comments: rows
      .filter((r) => r.reason || r.freeComment)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(describe),
    followups: followups.map((f) => ({ ...describe(f), overdue: f.overdue })),
    quotes: selectQuotes(rows).map(describe),
    chart: {
      colors: CHART_COLORS,
      histogram: {
        labels: hist.map((_, i) => faDigits(i)),
        counts: hist,
        categories: hist.map((_, i) => categoryOf(i)),
      },
      trend: {
        labels: trend.map((p) => faDayMonth(`${p.day}T12:00:00+03:30`)),
        counts: trend.map((p) => p.count),
        nps: trend.map((p) => (p.cumulativeNps === null ? null : Math.round(p.cumulativeNps * 10) / 10)),
      },
      themes: {
        labels: themes.map((t) => t.label),
        detractor: themes.map((t) => t.detractor),
        passive: themes.map((t) => t.passive),
        promoter: themes.map((t) => t.promoter),
      },
      labels: CATEGORY_LABELS,
    },
  };
}

export type DashboardData = ReturnType<typeof loadDashboard>;
