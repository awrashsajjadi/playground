import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tehranDayKey } from '../../src/core/date.ts';
import { faNumber, faSigned } from '../../src/core/fa.ts';
import { clearDemo, coherentLastOrder, DEMO_CUSTOMERS, DEMO_RESPONSES, hasRealData, seedDemo } from '../../src/services/demo.ts';
import { MIN_FILL_MS } from '../../src/services/submit.ts';
import { count, createTestApp, getToken, login, submitJson, type TestApp } from '../helpers.ts';

let t: TestApp;
let auth: { cookie: string; csrf: string };

beforeEach(async () => {
  t = await createTestApp();
  auth = await login(t.app, 'سارا');
});
afterEach(async () => {
  await t.app.close();
});

const get = (url: string) => t.app.inject({ url, headers: { cookie: auth.cookie } });

async function respond(body: Record<string, unknown>) {
  const tk = await getToken(t.app);
  t.advance(MIN_FILL_MS);
  const res = await submitJson(t.app, { tk, ...body });
  expect(res.statusCode).toBe(201);
}

/** NPS and margin of error computed straight from the table, independent of the app code. */
function npsFromDb(where = "kind <> 'test'") {
  const r = t.db
    .prepare(`SELECT SUM(category = 'promoter') p, SUM(category = 'detractor') d, COUNT(*) n FROM responses WHERE ${where}`)
    .get() as { p: number; d: number; n: number };
  const p = r.p / r.n;
  const d = r.d / r.n;
  return { nps: (p - d) * 100, moe: 1.96 * Math.sqrt((p + d - (p - d) ** 2) / r.n) * 100, n: r.n };
}

describe('demo data', () => {
  it('question 8 never contradicts what the demo customer wrote', () => {
    seedDemo(t.db, t.config, { now: t.config.closesAt.getTime() });
    // A damage or lateness complaint never sits next to «سالم و به‌موقع», and «به‌موقع» praise never next to a problem.
    expect(count(t.db, `SELECT COUNT(*) n FROM responses WHERE last_order LIKE '%on_time_ok%' AND (
      reason LIKE '%پاره%' OR reason LIKE '%کسری%' OR reason LIKE '%دیر رسید%' OR reason LIKE '%تأخیر%'
      OR free_comment LIKE '%معیوب%' OR free_comment LIKE '%وضع ارسال%')`)).toBe(0);
    expect(count(t.db, `SELECT COUNT(*) n FROM responses WHERE reason LIKE '%به‌موقع%' AND last_order IS NOT NULL
      AND last_order <> '["on_time_ok"]'`)).toBe(0);
    expect(coherentLastOrder(['on_time_ok'], ['کیسه‌ها پاره رسیده بود و نصف جنس ریخته بود.', null])).toEqual(['damaged_incomplete']);
    expect(coherentLastOrder(['bit_late'], ['سفارش آخر سه روز دیر رسید و چند مشتری رو از دست دادم.'])).toEqual(['very_late']);
    expect(coherentLastOrder(['very_late'], ['ارسال به اهواز همیشه با تأخیره.'])).toEqual(['very_late']);
    expect(coherentLastOrder(['bit_late', 'damaged_incomplete'], ['ارسال سریع و به‌موقع، حتی توی شلوغی‌های آخر سال.'])).toEqual(['on_time_ok']);
    expect(coherentLastOrder([], ['کیسه‌ها پاره رسیده بود و نصف جنس ریخته بود.'])).toEqual([]); // skipped stays skipped
  });

  it('seeds 500 customers and 180 responses, all marked as demo; clear removes only demo rows', async () => {
    const result = seedDemo(t.db, t.config, { now: t.now() });
    expect(result).toMatchObject({ customers: DEMO_CUSTOMERS, responses: DEMO_RESPONSES });
    expect(count(t.db, 'SELECT COUNT(*) n FROM customers WHERE is_demo = 1')).toBe(500);
    expect(count(t.db, "SELECT COUNT(*) n FROM responses WHERE kind = 'demo'")).toBe(180);
    expect(count(t.db, 'SELECT COUNT(*) n FROM responses WHERE customer_id IS NULL')).toBe(15);
    // About 30% took the quick path (score + mobile only), spec §8.
    const quick = count(t.db, `SELECT COUNT(*) n FROM responses WHERE reason IS NULL AND free_comment IS NULL
      AND missing_product IS NULL AND heard_from IS NULL AND last_order IS NULL AND r_quality IS NULL AND r_packaging IS NULL`);
    expect(quick / 180).toBeGreaterThan(0.2);
    expect(quick / 180).toBeLessThan(0.4);
    expect(count(t.db, 'SELECT COUNT(*) n FROM responses WHERE reason IS NOT NULL OR free_comment IS NOT NULL')).toBeGreaterThan(70);
    expect(count(t.db, 'SELECT COUNT(*) n FROM responses WHERE r_consistency IS NOT NULL')).toBeGreaterThan(100);
    expect(count(t.db, "SELECT COUNT(*) n FROM responses WHERE last_order LIKE '%damaged_incomplete%'")).toBeGreaterThan(0);
    expect(count(t.db, 'SELECT COUNT(*) n FROM responses WHERE missing_product IS NOT NULL')).toBeGreaterThan(10);
    // On day 2 only a few calls are logged so far (more after the campaign, see below).
    expect(count(t.db, 'SELECT COUNT(*) n FROM responses WHERE followup_answers IS NOT NULL')).toBeGreaterThan(0);
    expect(count(t.db, "SELECT COUNT(*) n FROM responses WHERE followup_status = 'todo'")).toBeGreaterThan(5);
    // Funnel: 180 finished + 183 who left early, the score kept for those who chose one.
    expect(count(t.db, "SELECT COUNT(DISTINCT session_id) n FROM events WHERE type = 'view'")).toBe(363);
    expect(count(t.db, "SELECT COUNT(*) n FROM events WHERE type = 'nps_selected' AND nps IS NULL")).toBe(0);
    expect(count(t.db, "SELECT COUNT(*) n FROM events WHERE type = 'nps_selected'")).toBe(228);
    expect(hasRealData(t.db)).toBe(false);

    // All demo responses fall inside the campaign window.
    const range = t.db.prepare("SELECT MIN(created_at) a, MAX(created_at) b FROM responses").get() as { a: string; b: string };
    expect(Date.parse(range.a)).toBeGreaterThanOrEqual(t.config.opensAt.getTime());
    expect(Date.parse(range.b)).toBeLessThanOrEqual(t.config.closesAt.getTime());

    // A real response arrives; clearing demo data must keep it.
    await respond({ nps: 9, mobile: '09120000001' });
    expect(hasRealData(t.db)).toBe(true);
    expect(clearDemo(t.db)).toEqual({ responses: 180, customers: 500, events: expect.any(Number) });
    expect(t.db.prepare('SELECT kind, mobile FROM responses').all()).toEqual([{ kind: 'live', mobile: '09120000001' }]);
    expect(count(t.db, "SELECT COUNT(*) n FROM events WHERE session_id LIKE 'demo-%'")).toBe(0);
  });

  it('is reproducible (fixed seed)', () => {
    seedDemo(t.db, t.config, { now: t.now() });
    const first = npsFromDb();
    seedDemo(t.db, t.config, { now: t.now() });
    expect(npsFromDb()).toEqual(first);
  });

  it('never dates anything in the future: mid-campaign the data stops at "now", with the same answers', () => {
    const now = Date.parse('2026-11-12T15:00:00+03:30'); // day 5 of 7
    seedDemo(t.db, t.config, { now });
    const latest = (sql: string) => Date.parse((t.db.prepare(sql).get() as { m: string }).m);
    expect(latest('SELECT MAX(created_at) m FROM responses')).toBeLessThanOrEqual(now);
    expect(latest('SELECT MAX(followup_at) m FROM responses')).toBeLessThanOrEqual(now);
    expect(latest('SELECT MAX(created_at) m FROM events')).toBeLessThanOrEqual(now);
    expect(latest('SELECT MIN(created_at) m FROM responses')).toBeGreaterThanOrEqual(t.config.opensAt.getTime());
    const days = (t.db.prepare('SELECT DISTINCT created_at c FROM responses').all() as { c: string }[]).map((r) => tehranDayKey(r.c));
    expect([...new Set(days)].sort()).toEqual(['2026-11-08', '2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12']);
    // Only the timestamps move: the answers are the same as a seed taken after the campaign.
    const midCampaign = npsFromDb();
    seedDemo(t.db, t.config, { now: t.config.closesAt.getTime() + 1 });
    expect(npsFromDb()).toEqual(midCampaign);
    expect(latest('SELECT MAX(created_at) m FROM responses')).toBeGreaterThan(now);
    // After the campaign a fair number of calls are logged with answers (spec §8: «چند جواب تماس پیگیری»).
    expect(count(t.db, 'SELECT COUNT(*) n FROM responses WHERE followup_answers IS NOT NULL')).toBeGreaterThan(10);
  });

  it('can be cleared from the panel (hosts without a shell); real data stays', async () => {
    seedDemo(t.db, t.config, { now: t.now() });
    await respond({ nps: 7, mobile: '09120000001' });
    const post = (csrf: string) =>
      t.app.inject({
        method: 'POST', url: '/admin/demo-data/delete',
        headers: { cookie: auth.cookie, 'content-type': 'application/x-www-form-urlencoded' }, payload: `_csrf=${csrf}`,
      });
    expect((await post('wrong')).statusCode).toBe(403);
    const res = await post(auth.csrf);
    expect(res.headers.location).toBe('/admin?msg=demo_deleted&n=180');
    expect(count(t.db, 'SELECT COUNT(*) n FROM customers')).toBe(0);
    expect(t.db.prepare('SELECT kind, mobile FROM responses').all()).toEqual([{ kind: 'live', mobile: '09120000001' }]);
    const home = await get('/admin?msg=demo_deleted&n=180');
    expect(home.body).toContain('داده‌ی دمو پاک شد (۱۸۰ پاسخ نمایشی)');
    expect(home.body).not.toContain('id="demo-data"');
  });

  it('admin pages show the demo warning and exports get a DEMO- prefix', async () => {
    seedDemo(t.db, t.config, { now: t.now() });
    const home = (await get('/admin')).body;
    expect(home).toContain('داده‌ی نمایشی (دمو) در دیتابیس است');
    expect(home).toContain('action="/admin/demo-data/delete"');
    expect((await get('/admin/export/responses.csv')).headers['content-disposition']).toContain('DEMO-sharifian-nps-responses');
  });
});

describe('GET /admin/dashboard', () => {
  it('requires a session', async () => {
    const res = await t.app.inject({ url: '/admin/dashboard' });
    expect(res.statusCode).toBe(302);
  });

  it('renders every section, and the NPS ± margin matches a direct calculation', async () => {
    seedDemo(t.db, t.config, { now: t.now() });
    const res = await get('/admin/dashboard');
    expect(res.statusCode).toBe(200);
    const expected = npsFromDb();
    expect(res.body).toContain(`<strong class="hero" dir="ltr">${faSigned(expected.nps)}</strong>`);
    expect(res.body).toContain(`± ${faNumber(expected.moe, 1)}`);
    expect(res.body).toContain(`n = ${faNumber(180)}`);
    for (const marker of [
      'class="segbar"', 'id="ch-hist"', 'id="ch-nps"', 'id="ch-daily"', 'عملکرد کانال‌ها', 'class="funnel"',
      'id="ch-themes"', 'NPS به تفکیک سگمنت', 'id="comments"', 'id="followups"', 'id="dash-data"',
      'زدن «شروع»', 'تمام کردن آخرین خرید و ستاره‌ها', 'رد شدن از صفحه‌ی امتیاز', 'رد شدن از صفحه‌ی ارسال و آشنایی', 'دلیل امتیاز:', 'حرف آخر:', 'ثبت تماس',
    ]) {
      expect(res.body, marker).toContain(marker);
    }
    expect(res.body.match(/class="nps-table"/g)).toHaveLength(8); // channels + shipping + source + last purchase groups + 4 segments
    // Every funnel stage has its own fill color (7 since D157), and no value leaks into the page as undefined/NaN.
    const fills = [...res.body.matchAll(/class="f-fill" style="width:[\d.]+%;background:(#[0-9a-f]{6})"/g)].map((m) => m[1]);
    expect(fills).toHaveLength(7);
    expect(new Set(fills).size).toBe(7);
    expect(res.body).not.toMatch(/\bundefined\b|\bNaN\b/);
    expect(res.body).toContain('نمونه کم — قابل اتکا نیست');
    const data = JSON.parse(/<script type="application\/json" id="dash-data">(.*?)<\/script>/s.exec(res.body)![1]!);
    expect(data.histogram.counts.reduce((a: number, b: number) => a + b, 0)).toBe(180);
    expect(data.trend.labels).toHaveLength(7);
    // "Now" is day 2 (D87): the cumulative line has values up to today and none for the 5 days still to come.
    expect(data.trend.nps.slice(0, 2).every((v: number | null) => typeof v === 'number')).toBe(true);
    expect(data.trend.nps.slice(2)).toEqual([null, null, null, null, null]);
  });

  it('applies filters (and the KPI follows them); unknown filter values are ignored', async () => {
    seedDemo(t.db, t.config, { now: t.now() });
    const res = await get(`/admin/dashboard?city=${encodeURIComponent('تهران')}&matched=1`);
    const expected = npsFromDb("kind <> 'test' AND customer_id IN (SELECT id FROM customers WHERE city = 'تهران')");
    expect(res.body).toContain(`<strong class="hero" dir="ltr">${faSigned(expected.nps)}</strong>`);
    expect(res.body).toContain(`n = ${faNumber(expected.n)}`);
    const bogus = await get('/admin/dashboard?city=%3Cscript%3E&src=evil&from=1999-01-01');
    expect(bogus.statusCode).toBe(200);
    expect(bogus.body).toContain(`n = ${faNumber(180)}`);
  });

  it('shows an empty dashboard without errors', async () => {
    const res = await get('/admin/dashboard');
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('<strong class="hero" dir="ltr">—</strong>');
    expect(res.body).toContain('موردی برای پیگیری در این بازه نیست.');
    expect(res.body).toContain('نظری پیدا نشد.');
  });
});

describe('follow-up call page (spec §5)', () => {
  async function detractorId(): Promise<number> {
    t.db.prepare("INSERT INTO customers (mobile, name, company, city, value_tier, sales_rep, imported_at) VALUES ('09121234567', 'رضا', 'پخش رضا', 'اهواز', 'A', 'r03', 'x')").run();
    await respond({
      nps: 2, mobile: '09121234567', reason: 'دیر رسید و جنس کم بود', r_quality: 3, r_consistency: 2,
      last_order: ['very_late', 'damaged_incomplete'], heard_from: 'friends', missing_product: 'هل سبز', free_comment: 'پیگیری کنید',
    });
    return (t.db.prepare('SELECT id FROM responses').get() as { id: number }).id;
  }
  const postJson = (id: number | string, body: unknown, csrf = auth.csrf) =>
    t.app.inject({
      method: 'POST', url: `/admin/followups/${id}`, payload: JSON.stringify(body),
      headers: { cookie: auth.cookie, 'content-type': 'application/json', accept: 'application/json', 'x-csrf-token': csrf },
    });
  const postForm = (id: number, fields: Record<string, string>) =>
    t.app.inject({
      method: 'POST', url: `/admin/followups/${id}`,
      headers: { cookie: auth.cookie, 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ _csrf: auth.csrf, ...fields }).toString(),
    });

  it('requires a session', async () => {
    const id = await detractorId();
    expect((await t.app.inject({ url: `/admin/followups/${id}` })).statusCode).toBe(302);
    expect((await t.app.inject({ method: 'POST', url: `/admin/followups/${id}`, payload: {} })).statusCode).toBe(401);
  });

  it('shows the customer and all their answers above the 5 call questions; «تماس گرفته شد» is preselected', async () => {
    const id = await detractorId();
    const res = await get(`/admin/followups/${id}?back=tier%3DA`);
    expect(res.statusCode).toBe(200);
    const html = res.body;
    for (const text of [
      'ثبت تماس: رضا', 'href="tel:09121234567"', 'پخش رضا · اهواز', 'سطح A · r03', 'دیر رسید و جنس کم بود',
      'خیلی دیر، ناقص یا آسیب‌دیده', 'دوستان', 'هل سبز', 'پیگیری کنید', '۳ از ۵', '۲ از ۵',
      ...t.config.survey.followup.questions.map((q) => q.label),
      '<option value="called" selected>تماس گرفته شد</option>', 'href="/admin/dashboard?tier=A#fu-',
    ]) {
      expect(html, text).toContain(text);
    }
    expect(html.match(/name="a_/g)).toHaveLength(5);
    expect(html).toContain('<option value="4">۴</option>');
  });

  it('saves status, note and the answers, and records who and when (JSON)', async () => {
    const id = await detractorId();
    const res = await postJson(id, {
      status: 'called', note: 'قرار شد بار بعدی جبران شود',
      answers: { top_product: 'زعفران', order_channel: 'wa', shipping_info: 'no', problem_trust: 2, bigger_order: '' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, status: 'called', statusLabel: 'تماس گرفته شد', by: 'سارا' });
    expect(t.db.prepare('SELECT followup_status s, followup_note n, followup_by b, followup_at a, followup_answers x FROM responses').get()).toEqual({
      s: 'called', n: 'قرار شد بار بعدی جبران شود', b: 'سارا', a: expect.stringMatching(/^2026-11-09T/),
      x: '{"top_product":"زعفران","order_channel":"wa","shipping_info":"no","problem_trust":2}',
    });
    // The dashboard queue and the call page reflect it.
    const queue = (await get('/admin/dashboard')).body;
    expect(queue).toContain('تماس گرفته شد<br><small class="muted">سارا');
    expect(queue).toContain('قرار شد بار بعدی جبران شود');
    const again = (await get(`/admin/followups/${id}`)).body;
    expect(again).toContain('<option value="called" selected>');
    expect(again).toContain('value="زعفران"');
    expect(again).toContain('<option value="wa" selected>واتساپ</option>');
    expect(again).toContain('<option value="2" selected>۲</option>');
  });

  it('every call answer is optional; an empty form stores no answers', async () => {
    const id = await detractorId();
    expect((await postJson(id, { status: 'unreachable' })).statusCode).toBe(200);
    expect(t.db.prepare('SELECT followup_status s, followup_answers x, followup_note n FROM responses').get()).toEqual({
      s: 'unreachable', x: null, n: null,
    });
  });

  it('rejects a bad status or answer (400), an unknown id (404) and a missing CSRF token (403)', async () => {
    const id = await detractorId();
    expect((await postJson(id, { status: 'hacked' })).json()).toMatchObject({ error: 'invalid', fields: { status: 'invalid' } });
    expect((await postJson(id, { status: 'none' })).statusCode).toBe(400);
    const bad = await postJson(id, { status: 'called', answers: { order_channel: 'fax', problem_trust: 6, top_product: 'ز'.repeat(201) } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().fields).toEqual({ answers: { order_channel: 'invalid', problem_trust: 'invalid', top_product: 'too_long' } });
    expect((await postJson(id, { status: 'called', note: 'ن'.repeat(1001) })).json().fields).toEqual({ note: 'too_long' });
    expect((await postJson(9999, { status: 'called' })).statusCode).toBe(404);
    expect((await postJson('abc', { status: 'called' })).statusCode).toBe(404);
    expect((await get('/admin/followups/9999')).statusCode).toBe(404);
    expect((await postJson(id, { status: 'called' }, 'nope')).statusCode).toBe(403);
    expect(t.db.prepare('SELECT followup_status FROM responses').get()).toEqual({ followup_status: 'todo' });
  });

  it('works without JavaScript: form post → back to the row on the dashboard; errors re-render with values kept', async () => {
    const id = await detractorId();
    const bad = await postForm(id, { status: 'resolved', note: 'یادداشت', a_order_channel: 'fax', a_top_product: 'دارچین', back: 'tier=A' });
    expect(bad.statusCode).toBe(400);
    expect(bad.body).toContain('<span class="field-error">مقدار معتبر نیست.</span>');
    expect(bad.body).toContain('value="دارچین"');
    expect(bad.body).toContain('<option value="resolved" selected>');
    expect(bad.body).toContain('>یادداشت</textarea>');

    const res = await postForm(id, { status: 'resolved', note: '', a_problem_trust: '5', back: 'tier=A' });
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe(`/admin/dashboard?tier=A#fu-${id}`);
    expect(t.db.prepare('SELECT followup_status s, followup_answers x FROM responses').get()).toEqual({ s: 'resolved', x: '{"problem_trust":5}' });
  });

  it('ignores a "back" value that is not our own query string', async () => {
    const id = await detractorId();
    const res = await postForm(id, { status: 'called', back: '//evil.example/x' });
    expect(res.headers.location).toBe(`/admin/dashboard#fu-${id}`);
  });
});

describe('featured quotes', () => {
  it('toggles a featured quote', async () => {
    await respond({ nps: 2, mobile: '09121234567', reason: 'دیر رسید و جنس کم بود' });
    const id = (t.db.prepare('SELECT id FROM responses').get() as { id: number }).id;
    const post = (featured: boolean) =>
      t.app.inject({
        method: 'POST', url: `/admin/responses/${id}/featured`, payload: JSON.stringify({ featured }),
        headers: { cookie: auth.cookie, 'content-type': 'application/json', accept: 'application/json', 'x-csrf-token': auth.csrf },
      });
    expect((await post(true)).json()).toEqual({ ok: true, featured: true });
    expect(count(t.db, 'SELECT featured n FROM responses')).toBe(1);
    await post(false);
    expect(count(t.db, 'SELECT featured n FROM responses')).toBe(0);
  });
});

describe('GET /admin/report', () => {
  it('prints KPIs, charts and at most 10 anonymous quotes', async () => {
    seedDemo(t.db, t.config, { now: t.now() });
    const res = await get('/admin/report');
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('data-mode="report"');
    expect(res.body).toContain('گزارش نظرسنجی رضایت مشتریان (NPS)');
    expect(res.body).toContain('id="ch-themes"');
    const quotes = res.body.split('<section class="r-block r-quotes">')[1]!.split('</section>')[0]!;
    expect(quotes.match(/<li class="q-/g)).toHaveLength(10);
    // Quotes are anonymous: no customer names inside the quotes block.
    const names = t.db.prepare('SELECT name FROM customers WHERE name IS NOT NULL').all() as { name: string }[];
    expect(names.some((n) => quotes.includes(n.name))).toBe(false);
  });

  it('starred quotes come first, marked with a star', async () => {
    seedDemo(t.db, t.config, { now: t.now() });
    // Star a short promoter quote that the automatic pick (longest texts first) would not choose first.
    const pick = t.db
      .prepare("SELECT id, reason FROM responses WHERE category = 'promoter' AND reason IS NOT NULL AND length(reason) >= 12 ORDER BY length(reason), id LIMIT 1")
      .get() as { id: number; reason: string };
    t.db.prepare('UPDATE responses SET featured = 0').run(); // the demo stars a few itself
    t.db.prepare('UPDATE responses SET featured = 1 WHERE id = ?').run(pick.id);
    const res = await get('/admin/report');
    const quotes = res.body.split('<section class="r-block r-quotes">')[1]!.split('</section>')[0]!;
    const first = quotes.split('<li class="q-')[1]!;
    expect(first).toContain(`«${pick.reason}»`);
    expect(first).toContain('<span class="star-mark" title="انتخاب‌شده با ستاره">★</span>');
    expect(quotes.match(/class="star-mark"/g)).toHaveLength(1);
  });
});
