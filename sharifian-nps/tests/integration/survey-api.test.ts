import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RATING_KEYS } from '../../src/core/answers.ts';
import { FIELD_PAGE, LAST_PAGE, MIN_FILL_MS } from '../../src/services/submit.ts';
import { CLOSES, OPENS, count, createTestApp, getToken, login, submitForm, submitJson, type TestApp } from '../helpers.ts';

let t: TestApp;

beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => {
  await t.app.close();
});

/** All 12 items answered. */
const FULL = {
  nps: 9,
  reason: 'ادویه‌ها همیشه تازه‌ست',
  r_quality: 5,
  r_consistency: 4,
  r_ordering: 3,
  r_sales_team: 5,
  r_packaging: 2,
  last_order: ['bit_late', 'damaged_incomplete'],
  heard_from: 'google',
  missing_product: 'زعفران نیم‌مثقالی',
  free_comment: 'لیست قیمت رو هر ماه بفرستید',
  mobile: '0912 123 4567',
  contact_ok: true,
};

const responses = () => count(t.db, 'SELECT COUNT(*) n FROM responses');
const lastRow = () => t.db.prepare('SELECT * FROM responses ORDER BY id DESC LIMIT 1').get() as Record<string, unknown>;

/** Renders the form and waits past the 5-second minimum. */
async function token(query = ''): Promise<string> {
  const tk = await getToken(t.app, query);
  t.advance(MIN_FILL_MS);
  return tk;
}

/** The quick path: score + mobile only. */
async function minimal(overrides: Record<string, unknown> = {}, query = '') {
  return { tk: await token(query), nps: 9, mobile: '09121234567', ...overrides };
}

async function full(overrides: Record<string, unknown> = {}) {
  return { tk: await token(), ...FULL, ...overrides };
}

describe('GET /', () => {
  it('renders the RTL 10-page form: 11 score buttons, five star pages, the chips, one text box, a token and channel tracking', async () => {
    const res = await t.app.inject({ url: '/?src=wa&rep=r07' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.headers['cache-control']).toBe('no-store');
    const html = res.body;
    expect(html).toContain('<html lang="fa" dir="rtl">');
    expect(html.match(/<section class="step[^"]*" data-step="\d+"/g)).toHaveLength(10);
    expect(html).toContain('<section class="step welcome" data-step="1"');
    expect(html.match(/<section class="step step-rating"/g)).toHaveLength(5); // one rating per page (D168)
    expect(html.match(/<span class="star"/g)).toHaveLength(25);
    expect(html.match(/<span class="progress-seg">/g)).toHaveLength(9); // one block per question page
    expect(html.match(/type="radio" name="nps"/g)).toHaveLength(11);
    for (const key of RATING_KEYS) expect(html.match(new RegExp(`type="radio" name="${key}"`, 'g'))).toHaveLength(5);
    expect(html.match(/type="checkbox" name="last_order"/g)).toHaveLength(4);
    expect(html.match(/type="radio" name="heard_from"/g)).toHaveLength(4);
    // One text box for everyone (D168), plus the conditional «چرا…؟» under «آخرین خرید»; the score reason and the
    // requested product are no longer asked.
    expect(html.match(/<textarea/g)).toHaveLength(2);
    expect(html).toContain('name="free_comment" rows="4" maxlength="1500"');
    expect(html).toContain('name="lapsed_reason" rows="3" maxlength="1000"');
    expect(html).not.toContain('name="reason"');
    expect(html).not.toContain('name="missing_product"');
    expect(html).toContain('type="tel" inputmode="numeric" autocomplete="tel" dir="ltr"');
    expect(html).toContain('<input type="checkbox" name="contact_ok" value="1">'); // shown to everyone, unticked
    expect(html).toContain('name="src" value="wa"');
    expect(html).toContain('name="rep" value="r07"');
    expect(html).toMatch(/name="tk" value="[^"]+"/);
    expect(html).toContain('data-start-page="1"');
  });

  it('shows every §3 text from config, unchanged', async () => {
    const s = t.config.survey;
    const html = (await t.app.inject({ url: '/' })).body;
    const texts = [
      ...s.intro, s.nps.question, s.nps.lowLabel, s.nps.highLabel,
      s.ratings.title, ...s.ratings.items.map((i) => i.label), // the stars need no «۱ یعنی…» hint (D168)
      s.lastOrder.question, ...s.lastOrder.options.map((o) => o.label),
      s.heardFrom.question, ...s.heardFrom.options.map((o) => o.label),
      s.freeComment.question, s.freeComment.placeholder,
      s.mobile.question, s.mobile.contactOk, s.mobile.privacy, s.mobile.submit,
    ];
    for (const text of texts) expect(html).toContain(text);
  });

  it('FIELD_PAGE matches the rendered form: every field is on the page the server says (D168)', async () => {
    const html = (await t.app.inject({ url: '/' })).body;
    const pages = html.split('<section class="step').slice(1).map((part) => ({
      step: Number(/data-step="(\d+)"/.exec(part)![1]),
      body: part.slice(0, part.indexOf('</section>')),
    }));
    const pageOf = (name: string) => pages.find((p) => p.body.includes(`name="${name}"`))?.step;
    expect(pageOf('last_purchase')).toBe(FIELD_PAGE.last_purchase);
    expect(pageOf('lapsed_reason')).toBe(FIELD_PAGE.lapsed_reason);
    expect(pageOf(RATING_KEYS[0])).toBe(FIELD_PAGE.ratings);
    RATING_KEYS.forEach((key, i) => expect(pageOf(key), key).toBe(FIELD_PAGE.ratings + i)); // one per page, in order
    expect(pageOf('nps')).toBe(FIELD_PAGE.nps);
    expect(pageOf('last_order')).toBe(FIELD_PAGE.last_order);
    expect(pageOf('heard_from')).toBe(FIELD_PAGE.heard_from);
    expect(pageOf('free_comment')).toBe(FIELD_PAGE.free_comment);
    expect(pageOf('mobile')).toBe(FIELD_PAGE.mobile);
    expect(pages).toHaveLength(LAST_PAGE);
    // The funnel steps are named by the pages themselves.
    expect(pages.map((p) => /data-track="(\w+)"/.exec(p.body.slice(0, 250))?.[1] ?? null)).toEqual([
      'started', null, null, null, null, null, 'page2_done', 'page3_done', 'page4_done', null,
    ]);
  });

  it('falls back to src=direct for unknown channels and strips unsafe rep codes', async () => {
    const res = await t.app.inject({ url: '/?src=evil&rep=%3Cscript%3Ex' });
    expect(res.body).toContain('name="src" value="direct"');
    expect(res.body).toContain('name="rep" value="scriptx"');
  });

  it('shows the "starts at" page before opening and the closed page after closing', async () => {
    t.setNow('2026-11-07T12:00:00+03:30');
    const before = await t.app.inject({ url: '/' });
    expect(before.statusCode).toBe(200);
    expect(before.body).toContain('نظرسنجی از یکشنبه ۱۷ آبان ۱۴۰۵، ساعت ۸:۰۰ شروع می‌شه. منتظرتون هستیم!');
    expect(before.body).not.toContain('name="tk"');

    t.setNow('2026-11-15T00:00:00+03:30');
    const after = await t.app.inject({ url: '/' });
    expect(after.body).toContain('نظرسنجی تموم شده. از همراهی‌تون ممنونیم 🙏');
    expect(after.body).not.toContain('name="tk"');
  });

  it('sends security headers and a CSP that only allows our own scripts', async () => {
    const res = await t.app.inject({ url: '/' });
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['content-security-policy']).toMatch(/script-src 'self' 'sha256-[^']+'/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
  });

  it('gzips HTML when the browser accepts it', async () => {
    const res = await t.app.inject({ url: '/', headers: { 'accept-encoding': 'gzip, br' } });
    expect(res.headers['content-encoding']).toBe('gzip');
  });
});

describe('POST /api/submit (JSON)', () => {
  it('«آخرین خرید»: the answer is stored; «چرا…؟» only with six months or more, otherwise dropped (D167)', async () => {
    const row = () => t.db.prepare('SELECT last_purchase, lapsed_reason, theme_tags FROM responses ORDER BY id DESC').get();
    expect((await submitJson(t.app, await minimal({ mobile: '09121230001', last_purchase: 'over_1y', lapsed_reason: '  قیمت‌ها بالا بود  ' }))).statusCode).toBe(201);
    expect(row()).toMatchObject({ last_purchase: 'over_1y', lapsed_reason: 'قیمت‌ها بالا بود' });
    expect(JSON.parse((row() as { theme_tags: string }).theme_tags)).toContain('price'); // the reason feeds the themes
    expect((await submitJson(t.app, await minimal({ mobile: '09121230002', last_purchase: 'under_1m', lapsed_reason: 'typed, then changed' }))).statusCode).toBe(201);
    expect(row()).toMatchObject({ last_purchase: 'under_1m', lapsed_reason: null });
    expect((await submitJson(t.app, await minimal({ mobile: '09121230003' }))).statusCode).toBe(201);
    expect(row()).toMatchObject({ last_purchase: null, lapsed_reason: null });
  });

  it('«آخرین خرید»: an unknown answer or an over-long reason → 400 on page 2', async () => {
    const bad = await submitJson(t.app, await minimal({ last_purchase: 'yesterday' }));
    expect(bad.statusCode).toBe(400);
    expect(bad.json().fields).toEqual({ last_purchase: 'invalid' });
    const long = await submitJson(t.app, await minimal({ last_purchase: 'm6_12', lapsed_reason: 'ب'.repeat(1001) }));
    expect(long.statusCode).toBe(400);
    expect(long.json().fields).toEqual({ lapsed_reason: 'too_long' });
    expect(long.json().messages.lapsed_reason).toBe(t.config.survey.ui.errors.tooLong.replace('{max}', '۱۰۰۰'));
  });

  it('quick path: only the score and the mobile → 201, every other item null', async () => {
    const res = await submitJson(t.app, await minimal({ src: 'sms', rep: 'r01' }));
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ ok: true, status: 'created', category: 'promoter' });
    expect(lastRow()).toMatchObject({
      mobile: '09121234567', nps: 9, category: 'promoter', reason: null,
      r_quality: null, r_consistency: null, r_ordering: null, r_sales_team: null, r_packaging: null,
      last_order: null, heard_from: null, missing_product: null, free_comment: null,
      contact_ok: 0, src: 'sms', rep: 'r01', customer_id: null, followup_status: 'none', followup_answers: null,
      theme_tags: '[]', kind: 'live',
    });
    expect(count(t.db, "SELECT COUNT(*) n FROM events WHERE type = 'submitted' AND src = 'sms'")).toBe(1);
  });

  it('full path: all 12 items are stored, with category, customer and themes', async () => {
    t.db
      .prepare("INSERT INTO customers (mobile, name, company, value_tier, imported_at) VALUES ('09121234567', 'علی', 'عطاری علی', 'B', 'x')")
      .run();
    const res = await submitJson(t.app, await full({ src: 'bale' }));
    expect(res.statusCode).toBe(201);
    const row = lastRow();
    expect(row).toMatchObject({
      mobile: '09121234567',
      customer_id: 1,
      nps: 9,
      category: 'promoter',
      reason: 'ادویه‌ها همیشه تازه‌ست',
      r_quality: 5, r_consistency: 4, r_ordering: 3, r_sales_team: 5, r_packaging: 2,
      last_order: '["bit_late","damaged_incomplete"]',
      heard_from: 'google',
      missing_product: 'زعفران نیم‌مثقالی',
      free_comment: 'لیست قیمت رو هر ماه بفرستید',
      contact_ok: 1,
      src: 'bale',
      followup_status: 'todo', // contact_ok = 1
      theme_tags: '["price","quality"]',
      kind: 'live',
    });
    expect(row.duration_ms).toBe(MIN_FILL_MS);
    expect(String(row.ip_hash)).toMatch(/^[\w-]{16}$/); // salted hash (base64url), never the address
    expect(JSON.stringify(row)).not.toContain('10.0.'); // the raw IP is never stored
  });

  it('keeps question 8 in config order and drops repeats', async () => {
    await submitJson(t.app, await minimal({ last_order: ['damaged_incomplete', 'very_late', 'damaged_incomplete'] }));
    expect(lastRow().last_order).toBe('["very_late","damaged_incomplete"]');
  });

  it.each([
    [0, 'detractor'],
    [6, 'detractor'],
    [7, 'passive'],
    [8, 'passive'],
    [9, 'promoter'],
    [10, 'promoter'],
  ])('score %i → %s', async (nps, category) => {
    const res = await submitJson(t.app, await minimal({ nps }));
    expect(res.statusCode).toBe(201);
    expect(t.db.prepare('SELECT nps, category, followup_status FROM responses').get()).toEqual({ nps, category, followup_status: 'none' });
  });

  it.each([
    { name: 'contact_ok from a promoter', nps: 10, contact: true, tier: null, status: 'todo' },
    { name: 'contact_ok from a passive', nps: 7, contact: true, tier: 'C', status: 'todo' },
    { name: 'tier-A detractor without contact_ok', nps: 4, contact: false, tier: 'A', status: 'todo' },
    { name: 'tier-B detractor without contact_ok', nps: 4, contact: false, tier: 'B', status: 'none' },
    { name: 'tier-A passive without contact_ok', nps: 8, contact: false, tier: 'A', status: 'none' },
    { name: 'unmatched detractor without contact_ok', nps: 0, contact: false, tier: null, status: 'none' },
  ])('follow-up rule: $name → $status', async ({ nps, contact, tier, status }) => {
    if (tier) {
      t.db.prepare("INSERT INTO customers (mobile, value_tier, imported_at) VALUES ('09121234567', ?, 'x')").run(tier);
    }
    await submitJson(t.app, await minimal({ nps, contact_ok: contact }));
    expect(t.db.prepare('SELECT contact_ok, followup_status FROM responses').get()).toEqual({
      contact_ok: contact ? 1 : 0,
      followup_status: status,
    });
  });

  it('duplicate mobile → 409, no second response, attempt logged with its score', async () => {
    expect((await submitJson(t.app, await minimal({ mobile: '09121234567' }))).statusCode).toBe(201);
    const dup = await submitJson(t.app, await full({ mobile: '+98 912 123 4567', nps: 2 }));
    expect(dup.statusCode).toBe(409);
    expect(dup.json()).toEqual({ ok: false, error: 'duplicate', message: 'شما قبلاً نظرتون رو ثبت کردید، خیلی ممنون!' });
    expect(responses()).toBe(1);
    expect(t.db.prepare('SELECT mobile, nps FROM duplicate_attempts').all()).toEqual([{ mobile: '09121234567', nps: 2 }]);
    expect(t.alerts).toEqual([]); // the duplicate detractor raises no alert
  });

  it('rejects before opening and after closing (403)', async () => {
    const body = await minimal();
    t.setNow('2026-11-08T07:59:59+03:30');
    const early = await submitJson(t.app, body);
    expect(early.statusCode).toBe(403);
    expect(early.json().error).toBe('not_open');

    t.setNow('2026-11-15T00:00:00+03:30');
    const late = await submitJson(t.app, body);
    expect(late.statusCode).toBe(403);
    expect(late.json()).toMatchObject({ error: 'closed', message: 'نظرسنجی تموم شده. از همراهی‌تون ممنونیم 🙏' });
    expect(responses()).toBe(0);
  });

  it('accepts at the opening instant and at the closing instant (inclusive)', async () => {
    t.setNow(OPENS);
    expect((await submitJson(t.app, await minimal({ mobile: '09120000001' }))).statusCode).toBe(201);

    t.setNow(new Date(new Date(CLOSES).getTime() - 10_000).toISOString());
    const tk = await getToken(t.app);
    t.setNow(CLOSES);
    expect((await submitJson(t.app, { tk, nps: 5, mobile: '09120000002' })).statusCode).toBe(201);
    t.advance(1);
    expect((await submitJson(t.app, { tk, nps: 5, mobile: '09120000003' })).statusCode).toBe(403);
  });

  it('honeypot filled → rejected, nothing stored', async () => {
    const res = await submitJson(t.app, await full({ website: 'http://spam.example' }));
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('rejected');
    expect(responses()).toBe(0);
  });

  it('less than 5 seconds after the form was served → rejected; at 5 seconds → accepted', async () => {
    const tk = await getToken(t.app);
    t.advance(MIN_FILL_MS - 1);
    const res = await submitJson(t.app, { tk, nps: 9, mobile: '09121234567' });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'too_fast', message: t.config.survey.ui.errors.tooFast });
    t.advance(1);
    expect((await submitJson(t.app, { tk, nps: 9, mobile: '09121234567' })).statusCode).toBe(201);
  });

  it('missing or forged token → rejected', async () => {
    const res1 = await submitJson(t.app, { nps: 9, mobile: '09121234567' });
    expect(res1.json().error).toBe('bad_token');
    const tk = await token();
    const forged = tk.replace(/\.l\./, '.t.');
    expect((await submitJson(t.app, { tk: forged, nps: 9, mobile: '09121234567' })).json().error).toBe('bad_token');
    expect(responses()).toBe(0);
  });

  it('rate limit: the 11th submission from one IP within an hour → 429', async () => {
    const ip = '203.0.113.9';
    for (let i = 0; i < 10; i++) {
      const res = await submitJson(t.app, await minimal({ mobile: `0912000000${i}` }), ip);
      expect(res.statusCode).toBe(201);
    }
    const blocked = await submitJson(t.app, await minimal({ mobile: '09120000099' }), ip);
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error).toBe('rate_limited');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect((await submitJson(t.app, await minimal({ mobile: '09120000098' }), '203.0.113.10')).statusCode).toBe(201);
    t.advance(3600_000);
    expect((await submitJson(t.app, await minimal({ mobile: '09120000097' }), ip)).statusCode).toBe(201);
  });

  it('no visible client IP (shared hosting: socket, loopback or private): the per-IP limit is off, not shared by all', async () => {
    for (let i = 0; i < 12; i++) {
      const res = await submitJson(t.app, await minimal({ mobile: `0912200${String(i).padStart(4, '0')}` }), '127.0.0.1');
      expect(res.statusCode).toBe(201);
    }
    expect(t.db.prepare('SELECT COUNT(*) n FROM responses').get()).toEqual({ n: 12 });
  });

  it('only the score and the mobile are required', async () => {
    const res = await submitJson(t.app, { tk: await token() });
    expect(res.statusCode).toBe(400);
    expect(res.json().fields).toEqual({ nps: 'required', mobile: 'required' });
  });

  it.each([[11], [-1], ['abc'], ['7'], [7.5], [true]])('invalid score %s → 400', async (nps) => {
    const res = await submitJson(t.app, await full({ nps }));
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      error: 'invalid',
      fields: { nps: 'invalid' },
      messages: { nps: 'یه عدد از ۰ تا ۱۰ انتخاب کنید تا بتونیم ادامه بدیم.' },
    });
    expect(responses()).toBe(0);
  });

  it.each([[0], [6], [3.5], ['3'], [-2]])('invalid 1–5 rating %s → 400', async (value) => {
    const res = await submitJson(t.app, await minimal({ r_sales_team: value }));
    expect(res.statusCode).toBe(400);
    expect(res.json().fields).toEqual({ ratings: 'invalid' });
  });

  it('every rating may be skipped (null)', async () => {
    const res = await submitJson(t.app, await minimal({ r_quality: null, r_consistency: 1, r_packaging: 5 }));
    expect(res.statusCode).toBe(201);
    expect(t.db.prepare('SELECT r_quality, r_consistency, r_ordering, r_packaging FROM responses').get()).toEqual({
      r_quality: null, r_consistency: 1, r_ordering: null, r_packaging: 5,
    });
  });

  it.each([
    [['on_time_ok', 'bit_late'], 'conflict_exclusive', '«سالم و به‌موقع» با گزینه‌های دیگه جور درنمیاد؛ یکی‌شون رو بردارید.'],
    [['on_time_ok', 'damaged_incomplete'], 'conflict_exclusive', '«سالم و به‌موقع» با گزینه‌های دیگه جور درنمیاد؛ یکی‌شون رو بردارید.'],
    [['bit_late', 'very_late'], 'conflict_group', '«یه کم دیر» و «خیلی دیر» با هم جور درنمیان؛ یکی رو انتخاب کنید.'],
    [['lost'], 'invalid', 'متأسفیم، ثبت نظر انجام نشد. لطفاً چند لحظه بعد دوباره امتحان کنید.'],
    ['bit_late', 'invalid', 'متأسفیم، ثبت نظر انجام نشد. لطفاً چند لحظه بعد دوباره امتحان کنید.'],
    [[3], 'invalid', 'متأسفیم، ثبت نظر انجام نشد. لطفاً چند لحظه بعد دوباره امتحان کنید.'],
  ])('question 8 %j → 400 %s', async (lastOrder, code, message) => {
    const res = await submitJson(t.app, await minimal({ last_order: lastOrder }));
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ fields: { last_order: code }, messages: { last_order: message } });
  });

  it('question 8 accepts the allowed combinations', async () => {
    for (const [i, combo] of [['very_late', 'damaged_incomplete'], ['bit_late'], ['on_time_ok'], []].entries()) {
      expect((await submitJson(t.app, await minimal({ mobile: `0912000000${i}`, last_order: combo }))).statusCode).toBe(201);
    }
    expect(t.db.prepare('SELECT last_order FROM responses ORDER BY id').all()).toEqual([
      { last_order: '["very_late","damaged_incomplete"]' },
      { last_order: '["bit_late"]' },
      { last_order: '["on_time_ok"]' },
      { last_order: null },
    ]);
  });

  it.each([['cash'], ['FULL'], [1]])('unknown heard_from %s → 400', async (value) => {
    const res = await submitJson(t.app, await minimal({ heard_from: value }));
    expect(res.statusCode).toBe(400);
    expect(res.json().fields).toEqual({ heard_from: 'invalid' });
  });

  it.each([
    ['reason', 1000, 'متن حداکثر ۱۰۰۰ کاراکتر می‌تونه باشه.'],
    ['free_comment', 1500, 'متن حداکثر ۱۵۰۰ کاراکتر می‌تونه باشه.'],
    ['missing_product', 200, 'متن حداکثر ۲۰۰ کاراکتر می‌تونه باشه.'],
  ])('%s: %i characters pass, one more → 400, never cut (D116)', async (field, max, message) => {
    const over = await submitJson(t.app, await minimal({ [field]: 'ب'.repeat(max + 1) }));
    expect(over.statusCode).toBe(400);
    expect(over.json()).toMatchObject({ error: 'invalid', fields: { [field]: 'too_long' }, messages: { [field]: message } });
    expect(responses()).toBe(0);

    const exact = await submitJson(t.app, await minimal({ [field]: 'ب'.repeat(max) }));
    expect(exact.statusCode).toBe(201);
    expect(t.db.prepare(`SELECT length(${field}) n FROM responses`).get()).toEqual({ n: max });
  });

  it('counts characters as people do: 1000 emoji fit in question 2', async () => {
    const res = await submitJson(t.app, await minimal({ reason: '🙂'.repeat(1000) }));
    expect(res.statusCode).toBe(201);
  });

  it('cleans text answers: control characters removed, newlines unified, question 10 kept on one line', async () => {
    await submitJson(t.app, await minimal({
      reason: '  خوب\r\n\r\n\r\n\r\nعالی\u0007 ',
      missing_product: 'زعفران\nدارچین',
      free_comment: '   ',
    }));
    expect(t.db.prepare('SELECT reason, missing_product, free_comment FROM responses').get()).toEqual({
      reason: 'خوب\n\nعالی',
      missing_product: 'زعفران دارچین',
      free_comment: null,
    });
  });

  it('rejects non-text values in text fields', async () => {
    const res = await submitJson(t.app, await minimal({ reason: 123, free_comment: ['x'] }));
    expect(res.json().fields).toEqual({ reason: 'invalid', free_comment: 'invalid' });
  });

  it('reports every problem at once; the top message is the one on the earliest page', async () => {
    const res = await submitJson(t.app, await minimal({ nps: 12, r_packaging: 6, heard_from: 'cash', mobile: '021' }));
    const ui = t.config.survey.ui.errors;
    expect(res.json()).toEqual({
      ok: false,
      error: 'invalid',
      fields: { nps: 'invalid', ratings: 'invalid', heard_from: 'invalid', mobile: 'invalid' },
      messages: { nps: ui.nps, ratings: ui.generic, heard_from: ui.generic, mobile: t.config.survey.mobile.error },
      message: ui.generic, // ratings (page 2) come before the score (page 3) since D157
    });
  });

  it('invalid mobile → 400 with the friendly message', async () => {
    const res = await submitJson(t.app, await minimal({ mobile: '02112345678' }));
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      fields: { mobile: 'invalid' },
      message: 'این شماره درست به نظر نمی‌رسه، یه نگاه دوباره بندازید؟',
    });
  });

  it('alerts at once for a detractor, and for a damaged order even with a high score (D113)', async () => {
    t.db.prepare("INSERT INTO customers (mobile, name, company, value_tier, imported_at) VALUES ('09121111111', 'رضا', 'پخش رضا', 'B', 'x')").run();
    await submitJson(t.app, await full({ nps: 3, mobile: '09121111111', last_order: ['very_late'] }));
    await submitJson(t.app, await minimal({ nps: 7, mobile: '09122222222', last_order: ['bit_late'] }));
    await submitJson(t.app, await minimal({ nps: 10, mobile: '09123333333', last_order: ['damaged_incomplete'] }));
    await submitJson(t.app, await minimal({ nps: 9, mobile: '09124444444', last_order: ['on_time_ok'] }));
    expect(t.alerts).toEqual([
      {
        nps: 3, damaged: false, problems: ['خیلی دیر'], name: 'رضا', company: 'پخش رضا', reason: FULL.reason,
        freeComment: FULL.free_comment, contactOk: true, channel: 'مستقیم', test: false,
      },
      {
        nps: 10, damaged: true, problems: ['ناقص یا آسیب‌دیده'], name: null, company: null, reason: null,
        freeComment: null, contactOk: false, channel: 'مستقیم', test: false,
      },
    ]);
    expect(JSON.stringify(t.alerts)).not.toContain('0912');
  });
});

describe('POST /api/submit (classic form, no JavaScript)', () => {
  const fields = async (extra: [string, string][], wait = MIN_FILL_MS) => {
    const tk = await getToken(t.app);
    t.advance(wait);
    return [['tk', tk], ['src', 'call'], ...extra] as [string, string][];
  };

  it('success → 303 to /thanks (Post/Redirect/Get); string values, empty ratings and several chips', async () => {
    const res = await submitForm(t.app, await fields([
      ['nps', '8'], ['reason', ''], ['r_quality', '4'], ['r_consistency', ''], ['r_packaging', '2'],
      ['last_order', 'bit_late'], ['last_order', 'damaged_incomplete'], ['heard_from', 'friends'],
      ['missing_product', ''], ['free_comment', ''], ['mobile', '۰۹۱۲۱۲۳۴۵۶۷'], ['contact_ok', '1'],
    ]));
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe('/thanks');
    expect(t.db.prepare(`SELECT nps, reason, r_quality, r_consistency, r_ordering, r_packaging, last_order, heard_from,
      missing_product, free_comment, mobile, contact_ok, src, followup_status FROM responses`).get()).toEqual({
      nps: 8, reason: null, r_quality: 4, r_consistency: null, r_ordering: null, r_packaging: 2,
      last_order: '["bit_late","damaged_incomplete"]', heard_from: 'friends', missing_product: null, free_comment: null,
      mobile: '09121234567', contact_ok: 1, src: 'call', followup_status: 'todo',
    });
  });

  it('quick path works without JavaScript too', async () => {
    const res = await submitForm(t.app, await fields([['nps', '10'], ['mobile', '09121234567']]));
    expect(res.headers.location).toBe('/thanks');
    expect(responses()).toBe(1);
  });

  it('duplicate → 303 to /already', async () => {
    await submitForm(t.app, await fields([['nps', '9'], ['mobile', '09121234567']]));
    const res = await submitForm(t.app, await fields([['nps', '1'], ['mobile', '09121234567']]));
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe('/already');
  });

  it('invalid input → 400 with the form re-rendered on the first broken page, values kept, errors shown', async () => {
    const res = await submitForm(t.app, await fields([
      ['nps', '5'], ['last_purchase', 'm6_12'], ['lapsed_reason', 'سلام'], ['r_quality', '4'], ['last_order', 'on_time_ok'], ['last_order', 'very_late'],
      ['heard_from', 'google'], ['free_comment', 'یه حرف'], ['mobile', '123'],
    ]));
    expect(res.statusCode).toBe(400);
    const html = res.body;
    expect(html).toContain('data-start-page="9"'); // question 8 (page 9) comes before the mobile (page 10)
    expect(html).toContain('id="nps-5" value="5" checked');
    expect(html).toContain('id="lp-m6_12" value="m6_12" data-clearable checked');
    expect(html).toContain('class="reason lapsed is-open"'); // «چرا…؟» is open for six months or more
    expect(html).toContain('>سلام</textarea>');
    expect(html).toContain('id="r_quality-4" value="4" data-clearable checked');
    expect(html).toContain('id="lo-on_time_ok" value="on_time_ok" checked');
    expect(html).toContain('id="lo-very_late" value="very_late" checked');
    expect(html).toContain('id="hf-google" value="google" data-clearable checked');
    expect(html).toContain('>یه حرف</textarea>');
    expect(html).toContain('<p class="field-error" id="last_order-error" role="alert">«سالم و به‌موقع» با گزینه‌های دیگه جور درنمیاد؛ یکی‌شون رو بردارید.</p>');
    expect(html).toContain('<p class="field-error" id="mobile-error" role="alert">این شماره درست به نظر نمی‌رسه');
    expect(html).toContain('value="123" aria-describedby="mobile-error privacy" aria-invalid="true"');
    expect(responses()).toBe(0);
  });

  it('too fast → the form comes back on the last page with the wait message, answers kept', async () => {
    const res = await submitForm(t.app, await fields([['nps', '9'], ['mobile', '09121234567']], MIN_FILL_MS - 1));
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain('data-start-page="10"');
    expect(res.body).toContain(`<p class="form-error" id="form-error" role="alert">${t.config.survey.ui.errors.tooFast}</p>`);
    expect(res.body).toContain('id="nps-9" value="9" checked');
    expect(res.body).toContain('value="09121234567"');
  });

  it('a score outside 0–10 is caught here as well', async () => {
    const res = await submitForm(t.app, await fields([['nps', '11'], ['mobile', '09121234567']]));
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain('data-start-page="8"');
    expect(res.body).toContain('<p class="field-error" id="nps-error" role="alert">');
  });
});

describe('POST /api/events (funnel)', () => {
  const send = (payload: unknown) =>
    t.app.inject({
      method: 'POST',
      url: '/api/events',
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
      payload: typeof payload === 'string' ? payload : JSON.stringify(payload),
    });
  const events = () => t.db.prepare('SELECT type, nps, src FROM events ORDER BY id').all();

  it('stores each (session, step) once with the channel; nps_selected keeps the latest score', async () => {
    const tk = await getToken(t.app, '?src=bale');
    expect((await send({ tk, type: 'view', src: 'bale' })).statusCode).toBe(204);
    await send({ tk, type: 'view', src: 'bale' });
    await send({ tk, type: 'started', src: 'bale' });
    await send({ tk, type: 'nps_selected', nps: 4, src: 'bale' });
    await send({ tk, type: 'nps_selected', nps: 8, src: 'bale' });
    await send({ tk, type: 'page3_done', src: 'bale' });
    await send({ tk, type: 'page3_done', src: 'bale' });
    await send({ tk, type: 'page4_done', src: 'bale' });
    expect(events()).toEqual([
      { type: 'view', nps: null, src: 'bale' },
      { type: 'started', nps: null, src: 'bale' },
      { type: 'nps_selected', nps: 8, src: 'bale' },
      { type: 'page3_done', nps: null, src: 'bale' },
      { type: 'page4_done', nps: null, src: 'bale' },
    ]);
  });

  it('the server adds "submitted" for the same session when the answer is saved', async () => {
    const tk = await token('?src=wa');
    await send({ tk, type: 'view', src: 'wa' });
    await submitJson(t.app, { tk, nps: 9, mobile: '09121234567', src: 'wa' });
    expect(t.db.prepare('SELECT COUNT(DISTINCT session_id) n FROM events').get()).toEqual({ n: 1 });
    expect(events()).toEqual([
      { type: 'view', nps: null, src: 'wa' },
      { type: 'submitted', nps: null, src: 'wa' },
    ]);
  });

  it('rejects unknown types, forged tokens, client-sent "submitted" and a score without a valid value', async () => {
    const tk = await getToken(t.app);
    expect((await send({ tk, type: 'submitted' })).statusCode).toBe(400);
    expect((await send({ tk, type: 'score_selected', nps: 5 })).statusCode).toBe(400);
    expect((await send({ tk, type: 'nps_selected' })).statusCode).toBe(400);
    expect((await send({ tk, type: 'nps_selected', nps: 11 })).statusCode).toBe(400);
    expect((await send({ tk, type: 'nps_selected', nps: '5' })).statusCode).toBe(400);
    expect((await send({ tk: 'x.y.z', type: 'view' })).statusCode).toBe(400);
    expect((await send('not json')).statusCode).toBe(400);
    expect(count(t.db, 'SELECT COUNT(*) n FROM events')).toBe(0);
  });
});

describe('test mode (day-before checklist)', () => {
  it('a signed test link opens the form before the campaign; saved as kind=test, no funnel events', async () => {
    t.setNow('2026-11-07T10:00:00+03:30');
    const { cookie } = await login(t.app);
    const links = await t.app.inject({ url: '/admin/links', headers: { cookie } });
    const testUrl = /value="https:\/\/nazar\.example\.com\/(\?src=sms&amp;t=[^"]+)"/.exec(links.body)?.[1]?.replace(/&amp;/g, '&');
    expect(testUrl).toBeTruthy();

    const page = await t.app.inject({ url: `/${testUrl}` });
    expect(page.body).toContain(t.config.survey.ui.testBanner);
    const tk = /name="tk" value="([^"]+)"/.exec(page.body)![1]!;
    t.advance(MIN_FILL_MS);
    await send(tk);
    const res = await submitJson(t.app, { tk, ...FULL, nps: 2, src: 'sms' });
    expect(res.statusCode).toBe(201);
    // Same mobile again is fine in test mode.
    expect((await submitJson(t.app, { tk, nps: 3, mobile: FULL.mobile })).statusCode).toBe(201);
    expect(t.db.prepare('SELECT kind, COUNT(*) n FROM responses GROUP BY kind').all()).toEqual([{ kind: 'test', n: 2 }]);
    expect(count(t.db, 'SELECT COUNT(*) n FROM events')).toBe(0);
    expect(t.alerts).toHaveLength(2);
    expect(t.alerts.every((a) => a.test)).toBe(true);

    function send(token: string) {
      return t.app.inject({
        method: 'POST', url: '/api/events', payload: JSON.stringify({ tk: token, type: 'view' }), headers: { 'content-type': 'text/plain' },
      });
    }
  });

  it('an expired or forged test link does not unlock the form', async () => {
    t.setNow('2026-11-07T10:00:00+03:30');
    const res = await t.app.inject({ url: '/?t=abc.def' });
    expect(res.body).not.toContain('name="tk"');
  });
});

describe('other public pages', () => {
  it('thanks / already / robots / healthz / 404', async () => {
    const thanks = await t.app.inject({ url: '/thanks' });
    expect(thanks.body).toContain('ممنونیم 🙏 نظرتون ثبت شد.');
    expect(thanks.body).toContain('قول می‌دیم نتیجه‌ی این نظرسنجی و کارهایی که بر اساسش انجام می‌دیم رو باهاتون در میون بذاریم.');
    expect(thanks.body).toContain('href="https://sharifianshop.com"');
    expect(thanks.body).toContain('سری به فروشگاه بزنید');
    expect((await t.app.inject({ url: '/already' })).body).toContain('شما قبلاً نظرتون رو ثبت کردید، خیلی ممنون!');
    expect((await t.app.inject({ url: '/robots.txt' })).body).toContain('Disallow: /');
    expect((await t.app.inject({ url: '/healthz' })).json()).toEqual({ ok: true });
    const missing = await t.app.inject({ url: '/nope' });
    expect(missing.statusCode).toBe(404);
    expect(missing.body).toContain(t.config.survey.ui.states.notFound);
    expect((await t.app.inject({ url: '/api/nope' })).json()).toEqual({ ok: false, error: 'not_found' });
  });

  it('serves hashed assets with immutable caching and gzip', async () => {
    const page = await t.app.inject({ url: '/' });
    const css = /href="(\/assets\/css\/form\.[0-9a-f]{10}\.css)"/.exec(page.body)?.[1];
    expect(css).toBeTruthy();
    const res = await t.app.inject({ url: css!, headers: { 'accept-encoding': 'gzip' } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toContain('immutable');
    expect(res.headers['content-encoding']).toBe('gzip');
    expect((await t.app.inject({ url: '/assets/css/form.0000000000.css' })).statusCode).toBe(404);
  });
});
