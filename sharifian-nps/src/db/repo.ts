// All SQL in one place, as prepared statements.
import type { FollowupStatus } from '../config.ts';
import type { CustomerRecord } from '../core/customers-csv.ts';
import type { Category } from '../core/nps.ts';
import type { DB } from './db.ts';

export type { FollowupStatus };
export type ResponseKind = 'live' | 'test' | 'demo';
export type EventType = 'view' | 'started' | 'page2_done' | 'nps_selected' | 'page3_done' | 'page4_done' | 'submitted';

export interface CustomerMatch {
  id: number;
  name: string | null;
  company: string | null;
  sales_rep: string | null;
  value_tier: string | null;
}

/** The answer columns of a response (spec §4), shared by inserts and reads. */
export interface Answers {
  nps: number;
  category: Category;
  reason: string | null;
  r_quality: number | null;
  r_consistency: number | null;
  r_ordering: number | null;
  r_sales_team: number | null;
  r_packaging: number | null;
  /** JSON array of option ids, or null when question 8 was skipped. */
  last_order: string | null;
  heard_from: string | null;
  last_purchase: string | null;
  lapsed_reason: string | null;
  missing_product: string | null;
  free_comment: string | null;
}

export interface NewResponse extends Answers {
  mobile: string;
  customer_id: number | null;
  contact_ok: 0 | 1;
  src: string;
  rep: string | null;
  duration_ms: number | null;
  ip_hash: string | null;
  user_agent: string | null;
  created_at: string;
  followup_status: FollowupStatus;
  theme_tags: string;
  kind: ResponseKind;
}

/** Response joined with its customer — the row shape used by the dashboard, exports and the call form. */
export interface ResponseRow extends Answers {
  id: number;
  mobile: string;
  customer_id: number | null;
  contact_ok: number;
  src: string;
  rep: string | null;
  duration_ms: number | null;
  created_at: string;
  followup_status: FollowupStatus;
  followup_note: string | null;
  followup_by: string | null;
  followup_at: string | null;
  followup_answers: string | null;
  theme_tags: string;
  featured: number;
  kind: ResponseKind;
  name: string | null;
  company: string | null;
  city: string | null;
  province: string | null;
  customer_type: string | null;
  value_tier: string | null;
  sales_rep: string | null;
}

export interface Stats {
  live: number;
  demo: number;
  test: number;
  matched: number;
  todo: number;
  customers: number;
  demo_customers: number;
  duplicates: number;
}

export interface CustomerRow extends CustomerRecord {
  id: number;
  imported_at: string;
  is_demo: number;
}

export interface EventRow {
  session_id: string;
  type: EventType;
  nps: number | null;
  src: string;
  created_at: string;
}

const RESPONSE_COLUMNS = `
  r.id, r.mobile, r.customer_id, r.nps, r.category, r.reason,
  r.r_quality, r.r_consistency, r.r_ordering, r.r_sales_team, r.r_packaging,
  r.last_order, r.heard_from, r.last_purchase, r.lapsed_reason, r.missing_product, r.free_comment, r.contact_ok, r.src, r.rep,
  r.duration_ms, r.created_at, r.followup_status, r.followup_note, r.followup_by, r.followup_at, r.followup_answers,
  r.theme_tags, r.featured, r.kind,
  c.name, c.company, c.city, c.province, c.customer_type, c.value_tier, c.sales_rep`;

const TIER_ORDER_SQL = "CASE c.value_tier WHEN 'A' THEN 0 WHEN 'B' THEN 1 WHEN 'C' THEN 2 ELSE 3 END";

export function createRepo(db: DB) {
  const s = {
    customerByMobile: db.prepare<[string], CustomerMatch>(
      'SELECT id, name, company, sales_rep, value_tier FROM customers WHERE mobile = ?',
    ),
    liveResponseExists: db.prepare<[string], { x: number }>(
      "SELECT 1 AS x FROM responses WHERE mobile = ? AND kind = 'live'",
    ),
    insertResponse: db.prepare<NewResponse>(`
      INSERT INTO responses (mobile, customer_id, nps, category, reason,
        r_quality, r_consistency, r_ordering, r_sales_team, r_packaging,
        last_order, heard_from, last_purchase, lapsed_reason, missing_product, free_comment, contact_ok, src, rep,
        duration_ms, ip_hash, user_agent, created_at, followup_status, theme_tags, kind)
      VALUES (@mobile, @customer_id, @nps, @category, @reason,
        @r_quality, @r_consistency, @r_ordering, @r_sales_team, @r_packaging,
        @last_order, @heard_from, @last_purchase, @lapsed_reason, @missing_product, @free_comment, @contact_ok, @src, @rep,
        @duration_ms, @ip_hash, @user_agent, @created_at, @followup_status, @theme_tags, @kind)`),
    insertDuplicate: db.prepare<[string, number, string]>(
      'INSERT INTO duplicate_attempts (mobile, nps, created_at) VALUES (?, ?, ?)',
    ),
    // One row per (session, step). Re-choosing the score keeps the row and stores the latest value, since the
    // drop-off analysis needs the score the visitor had when they left (D106).
    insertEvent: db.prepare<[string, EventType, number | null, string, string]>(`
      INSERT INTO events (session_id, type, nps, src, created_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(session_id, type) DO UPDATE SET nps = excluded.nps
      WHERE events.type = 'nps_selected' AND events.nps IS NOT excluded.nps`),
    textsForRetag: db.prepare<[], { id: number; reason: string | null; free_comment: string | null; theme_tags: string }>(
      'SELECT id, reason, free_comment, theme_tags FROM responses',
    ),
    setThemeTags: db.prepare<[string, number]>('UPDATE responses SET theme_tags = ? WHERE id = ?'),
    rematch: db.prepare(`
      UPDATE responses SET customer_id = (SELECT c.id FROM customers c WHERE c.mobile = responses.mobile)
      WHERE customer_id IS NOT (SELECT c.id FROM customers c WHERE c.mobile = responses.mobile)`),
    // D104 applied after an import: a tier-A detractor who answered before the list was loaded still gets a call.
    // Only 'none' is promoted; a call already logged (or a later tier change) never moves an item back.
    queueTierA: db.prepare(`
      UPDATE responses SET followup_status = 'todo'
      WHERE followup_status = 'none' AND category = 'detractor'
        AND customer_id IN (SELECT id FROM customers WHERE value_tier = 'A')`),
    matchedCount: db.prepare<[], { matched: number; unmatched: number }>(`
      SELECT COALESCE(SUM(customer_id IS NOT NULL), 0) AS matched, COALESCE(SUM(customer_id IS NULL), 0) AS unmatched
      FROM responses WHERE kind <> 'test'`),
    customerMobiles: db.prepare<[], { mobile: string }>('SELECT mobile FROM customers'),
    upsertCustomer: db.prepare<CustomerRecord & { imported_at: string }>(`
      INSERT INTO customers (mobile, name, company, city, province, customer_type, value_tier, sales_rep,
        first_purchase_date, imported_at, is_demo)
      VALUES (@mobile, @name, @company, @city, @province, @customer_type, @value_tier, @sales_rep,
        @first_purchase_date, @imported_at, 0)
      ON CONFLICT(mobile) DO UPDATE SET
        name = COALESCE(excluded.name, customers.name),
        company = COALESCE(excluded.company, customers.company),
        city = COALESCE(excluded.city, customers.city),
        province = COALESCE(excluded.province, customers.province),
        customer_type = COALESCE(excluded.customer_type, customers.customer_type),
        value_tier = COALESCE(excluded.value_tier, customers.value_tier),
        sales_rep = COALESCE(excluded.sales_rep, customers.sales_rep),
        first_purchase_date = COALESCE(excluded.first_purchase_date, customers.first_purchase_date),
        imported_at = excluded.imported_at,
        is_demo = 0`),
    distinctReps: db.prepare<[], { rep: string }>(`
      SELECT DISTINCT sales_rep AS rep FROM customers WHERE sales_rep IS NOT NULL AND sales_rep <> '' ORDER BY rep`),
    stats: db.prepare<[], Stats>(`
      SELECT
        (SELECT COUNT(*) FROM responses WHERE kind = 'live') AS live,
        (SELECT COUNT(*) FROM responses WHERE kind = 'demo') AS demo,
        (SELECT COUNT(*) FROM responses WHERE kind = 'test') AS test,
        (SELECT COUNT(*) FROM responses WHERE kind <> 'test' AND customer_id IS NOT NULL) AS matched,
        (SELECT COUNT(*) FROM responses WHERE kind <> 'test' AND followup_status = 'todo') AS todo,
        (SELECT COUNT(*) FROM customers) AS customers,
        (SELECT COUNT(*) FROM customers WHERE is_demo = 1) AS demo_customers,
        (SELECT COUNT(*) FROM duplicate_attempts) AS duplicates`),
    npsScores: db.prepare<[], { nps: number }>("SELECT nps FROM responses WHERE kind <> 'test'"),
    responsesForExport: db.prepare<[], ResponseRow>(`
      SELECT ${RESPONSE_COLUMNS} FROM responses r LEFT JOIN customers c ON c.id = r.customer_id
      WHERE r.kind <> 'test' ORDER BY r.created_at`),
    responseById: db.prepare<[number], ResponseRow>(`
      SELECT ${RESPONSE_COLUMNS} FROM responses r LEFT JOIN customers c ON c.id = r.customer_id
      WHERE r.id = ? AND r.kind <> 'test'`),
    // The call queue (spec §6.14): open calls first, then detractors, then tier A, then the oldest.
    followups: db.prepare<[], ResponseRow>(`
      SELECT ${RESPONSE_COLUMNS} FROM responses r LEFT JOIN customers c ON c.id = r.customer_id
      WHERE r.kind <> 'test' AND r.followup_status <> 'none'
      ORDER BY r.followup_status <> 'todo', r.category <> 'detractor', ${TIER_ORDER_SQL}, r.created_at`),
    nonRespondents: db.prepare<[], CustomerRow>(`
      SELECT * FROM customers c
      WHERE NOT EXISTS (SELECT 1 FROM responses r WHERE r.mobile = c.mobile AND r.kind <> 'test')
      ORDER BY ${TIER_ORDER_SQL}, c.sales_rep, c.name`),
    customersLite: db.prepare<[], { city: string | null; customer_type: string | null; value_tier: string | null; sales_rep: string | null }>(
      'SELECT city, customer_type, value_tier, sales_rep FROM customers',
    ),
    events: db.prepare<[], EventRow>('SELECT session_id, type, nps, src, created_at FROM events'),
    responseReps: db.prepare<[], { rep: string }>(
      "SELECT DISTINCT rep FROM responses WHERE rep IS NOT NULL AND rep <> '' AND kind <> 'test'",
    ),
    updateFollowup: db.prepare<[string, string | null, string | null, string | null, string, number]>(`
      UPDATE responses SET followup_status = ?, followup_note = ?, followup_answers = ?, followup_by = ?, followup_at = ?
      WHERE id = ? AND kind <> 'test'`),
    setFeatured: db.prepare<[number, number]>("UPDATE responses SET featured = ? WHERE id = ? AND kind <> 'test'"),
    deleteByMobile: db.prepare<[string]>('DELETE FROM responses WHERE mobile = ?'),
    deleteTest: db.prepare("DELETE FROM responses WHERE kind = 'test'"),
  };

  return {
    findCustomerByMobile: (mobile: string) => s.customerByMobile.get(mobile),
    hasLiveResponse: (mobile: string) => s.liveResponseExists.get(mobile) !== undefined,
    insertResponse: (row: NewResponse) => Number(s.insertResponse.run(row).lastInsertRowid),
    insertDuplicate: (mobile: string, nps: number, createdAt: string) => {
      s.insertDuplicate.run(mobile, nps, createdAt);
    },
    /** Returns false when that step of that session was already stored (and, for the score, unchanged). */
    insertEvent: (sessionId: string, type: EventType, src: string, createdAt: string, nps: number | null = null) =>
      s.insertEvent.run(sessionId, type, type === 'nps_selected' ? nps : null, src, createdAt).changes > 0,
    textsForRetag: () => s.textsForRetag.all(),
    setThemeTags: (id: number, tagsJson: string) => {
      s.setThemeTags.run(tagsJson, id);
    },
    /** Links every response to the customer with the same mobile (or unlinks it if the customer is gone). */
    rematchAll: () =>
      db.transaction(() => {
        const changed = s.rematch.run().changes;
        const queued = s.queueTierA.run().changes;
        return { changed, queued, ...s.matchedCount.get()! };
      })(),
    customerMobiles: () => new Set(s.customerMobiles.all().map((r) => r.mobile)),
    upsertCustomer: (record: CustomerRecord, importedAt: string) => {
      s.upsertCustomer.run({ ...record, imported_at: importedAt });
    },
    distinctReps: () => s.distinctReps.all().map((r) => r.rep),
    stats: () => s.stats.get()!,
    npsScores: () => s.npsScores.all().map((r) => r.nps),
    responsesForExport: () => s.responsesForExport.all(),
    responseById: (id: number) => s.responseById.get(id),
    followups: () => s.followups.all(),
    nonRespondents: () => s.nonRespondents.all(),
    customersLite: () => s.customersLite.all(),
    events: () => s.events.all(),
    responseReps: () => s.responseReps.all().map((r) => r.rep),
    updateFollowup: (
      id: number,
      update: { status: FollowupStatus; note: string | null; answers: string | null; by: string | null; at: string },
    ) => s.updateFollowup.run(update.status, update.note, update.answers, update.by, update.at, id).changes > 0,
    setFeatured: (id: number, featured: boolean) => s.setFeatured.run(featured ? 1 : 0, id).changes > 0,
    deleteResponsesByMobile: (mobile: string) => s.deleteByMobile.run(mobile).changes,
    deleteTestResponses: () => s.deleteTest.run().changes,
    transaction: <T>(fn: () => T): T => db.transaction(fn)(),
  };
}

export type Repo = ReturnType<typeof createRepo>;
