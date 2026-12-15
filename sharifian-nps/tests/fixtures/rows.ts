// A dashboard row with every answer empty; tests set only what they need.
import type { Row } from '../../src/core/analytics.ts';
import { categorize } from '../../src/core/nps.ts';

let nextId = 1;

export function row(nps: number, extra: Partial<Row> = {}): Row {
  const id = nextId++;
  return {
    id, mobile: `0912000${String(id).padStart(4, '0')}`, nps, category: categorize(nps), reason: null,
    ratings: { r_quality: null, r_consistency: null, r_ordering: null, r_sales_team: null, r_packaging: null },
    lastOrder: [], heardFrom: null, lastPurchase: null, lapsedReason: null, missingProduct: null, freeComment: null,
    contactOk: false, src: 'sms', rep: null, durationMs: 40_000, createdAt: '2026-11-08T06:00:00.000Z', day: '2026-11-08',
    followupStatus: 'none', followupNote: null, followupBy: null, followupAt: null, followupAnswers: {}, themes: [],
    featured: false, customerId: null, name: null, company: null, city: null, province: null, customerType: null,
    tier: null, salesRep: null, ...extra,
  };
}
