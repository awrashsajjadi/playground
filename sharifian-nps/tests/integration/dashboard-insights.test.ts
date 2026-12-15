// Phase 3 dashboard sections (spec §6) and the printed report, end to end through fastify.inject.
// Data is built by hand so every expected number is known in advance; demo data checks the rest.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { faNumber, faPercent } from '../../src/core/fa.ts';
import type { FollowupQuestion } from '../../src/core/followup.ts';
import { seedDemo } from '../../src/services/demo.ts';
import { MIN_FILL_MS } from '../../src/services/submit.ts';
import { createTestApp, getToken, login, submitJson, type TestApp } from '../helpers.ts';

let t: TestApp;
let auth: { cookie: string; csrf: string };
let mobiles = 0;

beforeEach(async () => {
  t = await createTestApp();
  auth = await login(t.app, 'سارا');
});
afterEach(async () => {
  await t.app.close();
});

const get = async (url: string) => (await t.app.inject({ url, headers: { cookie: auth.cookie } })).body;

/** Submits one response through the real API (fresh mobile unless given). */
async function respond(body: Record<string, unknown>): Promise<void> {
  const tk = await getToken(t.app);
  t.advance(MIN_FILL_MS);
  mobiles++;
  const res = await submitJson(t.app, { tk, mobile: `0912${String(mobiles).padStart(7, '0')}`, ...body });
  expect(res.statusCode, res.body).toBe(201);
}

/** The HTML of one dashboard section, from its opening tag to the next section of the same kind. */
function section(html: string, id: string): string {
  const start = html.indexOf(`id="${id}"`);
  expect(start, `section #${id}`).toBeGreaterThan(-1);
  const rest = html.slice(start);
  const end = rest.search(/<\/section>\s*(<\/div>|<section|<h2 class="section-title"|<div class=)/);
  return end > 0 ? rest.slice(0, end) : rest;
}

const flat = (html: string) => html.replace(/\s+/g, ' ');

describe('KPI cards (spec §6 row 1)', () => {
  it('CSAT, shipping problem rate and the three shares match a direct calculation from the table', async () => {
    seedDemo(t.db, t.config, { now: t.now() });
    const html = await get('/admin/dashboard');

    const ratings = t.db
      .prepare(`SELECT v FROM (
        SELECT r_quality v FROM responses UNION ALL SELECT r_consistency FROM responses UNION ALL
        SELECT r_ordering FROM responses UNION ALL SELECT r_sales_team FROM responses UNION ALL SELECT r_packaging FROM responses
      ) WHERE v IS NOT NULL`)
      .all() as { v: number }[];
    const csat = ratings.reduce((a, r) => a + r.v, 0) / ratings.length;
    expect(html).toContain(`<span class="kpi-label">CSAT کلی</span><strong class="kpi-value">${faNumber(csat, 1)} <small>از ۵</small>`);
    expect(html).toContain(`میانگین ${faNumber(ratings.length)} نمره`);

    const orders = (t.db.prepare("SELECT last_order FROM responses WHERE kind <> 'test' AND last_order IS NOT NULL").all() as { last_order: string }[])
      .map((r) => JSON.parse(r.last_order) as string[]);
    const problems = orders.filter((o) => o.some((id) => id !== 'on_time_ok')).length;
    expect(html).toContain(
      `<span class="kpi-label">نرخ مشکل ارسال</span><strong class="kpi-value">${faPercent(problems / orders.length)}</strong>` +
        `<span class="kpi-sub">${faNumber(problems)} از ${faNumber(orders.length)} پاسخ به سؤال ۸</span>`,
    );

    const share = (cat: string) =>
      (t.db.prepare(`SELECT COUNT(*) n FROM responses WHERE category = ?`).get(cat) as { n: number }).n / 180;
    expect(html).toContain(`مروج<strong>${faPercent(share('promoter'))}</strong>`);
    expect(html).toContain(`خنثی<strong>${faPercent(share('passive'))}</strong>`);
    expect(html).toContain(`منتقد<strong>${faPercent(share('detractor'))}</strong>`);
    // Six cards, as the spec lists them (D117); the completion time moved under the funnel.
    expect(html.split('<section class="kpi-row"')[1]!.split('</section>')[0]!.match(/class="kpi[ "]/g)).toHaveLength(6);
    expect(section(html, 'funnel')).toContain('میانه‌ی زمان تکمیل فرم:');
  });
});

describe('factors and the importance–performance matrix (spec §6.6–6.7)', () => {
  // Built so each factor lands in one quadrant: consistency follows the score but is rated low (urgent), quality
  // follows it and is rated high (strength), price and ordering barely follow it (low and high), sales team is
  // constant and so has no importance at all.
  const NPS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 10];
  const R = {
    r_consistency: [1, 1, 1, 2, 2, 2, 3, 3, 3, 3, 4, 4],
    r_quality: [3, 3, 3, 4, 4, 4, 5, 5, 5, 5, 5, 5],
    r_packaging: [2, 1, 3, 2, 1, 3, 2, 1, 3, 2, 1, 3],
    r_ordering: [5, 4, 5, 4, 5, 4, 5, 4, 5, 4, 5, 4],
    r_sales_team: Array.from({ length: 12 }, () => 3),
  };
  async function seedFactors(times = 1): Promise<void> {
    for (let k = 0; k < times; k++) {
      for (let i = 0; i < NPS.length; i++) {
        await respond({
          nps: NPS[i], r_quality: R.r_quality[i], r_consistency: R.r_consistency[i], r_packaging: R.r_packaging[i],
          r_ordering: R.r_ordering[i], r_sales_team: R.r_sales_team[i],
        });
      }
    }
  }
  const row = (html: string, label: string) => {
    const m = new RegExp(`<th scope="row">${label}</th>(.*?)</tr>`).exec(flat(html));
    expect(m, label).not.toBeNull();
    return m![1]!;
  };

  it('each factor lands in the quadrant its data was built for; the constant one is left out; n < 30 warns', async () => {
    await seedFactors();
    const m = section(await get('/admin/dashboard'), 'matrix');
    expect(row(m, 'یکدستی کیفیت')).toContain('<td>اولویت فوری</td>');
    expect(row(m, 'کیفیت محصول')).toContain('<td>نقطه‌ی قوت؛ حفظش کن</td>');
    expect(row(m, 'کیفیت بسته‌بندی')).toContain('<td>فعلاً در اولویت نیست</td>');
    expect(row(m, 'راحتی سفارش')).toContain('<td>احتمالاً بیش‌ازحد سرمایه‌گذاری شده</td>');
    expect(m).not.toContain('<th scope="row">پاسخگویی فروش</th>');
    expect(m).toContain('بیرون از ماتریس: پاسخگویی فروش');
    // Spec wording of the warning, with the actual smallest n.
    expect(m).toContain(`نمونه برای محاسبه‌ی اهمیت کم است (کمترین تعداد نمره‌ی یک عامل: ${faNumber(12)}؛`);
    // Performance is the mean rating; importance is Spearman's rho with the score (0.968 for consistency).
    expect(row(m, 'یکدستی کیفیت')).toContain(`<td class="num">${faNumber(29 / 12, 2)}</td><td class="num"><bdi dir="ltr">${faNumber(0.968, 2)}</bdi>`);
    // Midlines are the means of the four plotted factors, not the middle of the scale.
    expect(flat(m)).toContain(`میانگین عملکرد (${faNumber((29 / 12 + 4.25 + 2 + 4.5) / 4, 2)})`);
    // The four quadrant titles, word for word from the spec.
    for (const title of ['اولویت فوری', 'نقطه‌ی قوت؛ حفظش کن', 'فعلاً در اولویت نیست', 'احتمالاً بیش‌ازحد سرمایه‌گذاری شده']) {
      expect(m).toContain(`">${title}</span>`);
    }
  });

  it('the three priorities: importance rank + weakness rank (D108), on the dashboard and in the report', async () => {
    await seedFactors();
    const order = (html: string) => [...html.split('<ol class="priorities">')[1]!.split('</ol>')[0]!.matchAll(/<strong>(.*?)<\/strong>/g)].map((x) => x[1]);
    // consistency 1 + 2 = 3, price 3 + 1 = 4, quality 2 + 3 = 5, ordering 4 + 4 = 8.
    expect(order(await get('/admin/dashboard'))).toEqual(['یکدستی کیفیت', 'کیفیت بسته‌بندی', 'کیفیت محصول']);
    const report = await get('/admin/report');
    expect(report).toContain('<h2>۳ عامل «اولویت فوری»</h2>');
    expect(order(report)).toEqual(['یکدستی کیفیت', 'کیفیت بسته‌بندی', 'کیفیت محصول']);
    expect(report).toContain('class="ipa-plot"');
  });

  it('no warning from 30 pairs per factor', async () => {
    await seedFactors(3); // 36 responses
    const m = section(await get('/admin/dashboard'), 'matrix');
    expect(m).not.toContain('نمونه برای محاسبه‌ی اهمیت کم است');
    expect(m).toContain('<td>اولویت فوری</td>');
  });

  it('factor means: n, the mean of everyone and of each category', async () => {
    await seedFactors();
    const f = flat(section(await get('/admin/dashboard'), 'factors'));
    expect(f).toContain(`کیفیت محصول<small>n = ${faNumber(12)}</small>`);
    expect(f).toContain(`<span class="f-mean">${faNumber(4.25, 1)}</span>`);
    // Detractors 0–6 rated quality 3,3,3,4,4,4,5; promoters 9,10,10 rated 5,5,5.
    expect(f).toContain(`title="منتقد: ${faNumber(26 / 7, 1)} (n = ${faNumber(7)})"`);
    expect(f).toContain(`title="مروج: ${faNumber(5, 1)} (n = ${faNumber(3)})"`);
    // The bar runs from 1 (right) to the mean: (4.25 − 1) / 4 of the track.
    expect(f).toContain('class="f-bar" style="width:81.25%"');
  });

  it('too little data: an explanation instead of a matrix', async () => {
    await respond({ nps: 9, r_quality: 5 });
    const m = section(await get('/admin/dashboard'), 'matrix');
    expect(m).toContain('هنوز داده‌ی کافی برای ماتریس نیست');
    expect(m).not.toContain('class="ipa-plot"');
  });
});

describe('«آخرین خرید» (D167)', () => {
  it('distribution, NPS per group, the lapsed share and their reasons; also on the wall, the queue and the report', async () => {
    await respond({ nps: 10, last_purchase: 'under_1m' });
    await respond({ nps: 9, last_purchase: 'm1_6' });
    await respond({ nps: 3, last_purchase: 'over_1y', lapsed_reason: 'از یه تأمین‌کننده‌ی محلی خرید می‌کنیم.', contact_ok: true });
    await respond({ nps: 6, last_purchase: 'm6_12' });
    await respond({ nps: 8 }); // skipped
    const html = await get('/admin/dashboard');
    const lp = flat(section(html, 'last-purchase'));
    expect(lp).toContain(`— ${faNumber(4)} جواب`);
    expect(lp).toContain(`<strong>${faPercent(0.5)}</strong> (${faNumber(2)} نفر) شش ماه یا بیشتر است که از ما خرید نکرده‌اند؛ NPS آن‌ها <bdi dir="ltr">−۱۰۰</bdi>`);
    expect(lp).toContain(`<span class="hb-label">بیش از ۱ سال پیش</span>`);
    expect(lp).toContain('از یه تأمین‌کننده‌ی محلی خرید می‌کنیم.');
    expect(lp).toContain(`— ${faNumber(1)} جواب</small></h3>`);
    // The comment wall and the follow-up queue show it too.
    expect(flat(section(html, 'comments'))).toContain('چرا مدتی خرید نکرده (بیش از ۱ سال پیش):</small> از یه تأمین‌کننده‌ی محلی خرید می‌کنیم.');
    expect(flat(section(html, 'followups'))).toContain('آخرین خرید: بیش از ۱ سال پیش');
    const report = flat(await get('/admin/report'));
    expect(report).toContain('آخرین خرید <small class="muted">— ۴ جواب</small>');
    expect(report).toContain('«از یه تأمین‌کننده‌ی محلی خرید می‌کنیم.»');
  });
});

describe('shipping and source (spec §6.8, D157)', () => {
  it('question 8: distribution over who answered and the NPS of each group (D110)', async () => {
    await respond({ nps: 10, last_order: ['on_time_ok'] });
    await respond({ nps: 9, last_order: ['on_time_ok'] });
    await respond({ nps: 3, last_order: ['very_late', 'damaged_incomplete'] });
    await respond({ nps: 5, last_order: ['bit_late'] });
    await respond({ nps: 8 }); // skipped question 8
    const html = await get('/admin/dashboard');
    const s = flat(section(html, 'shipping'));
    expect(s).toContain(`${faNumber(4)} نفر به این سؤال جواب داده‌اند`);
    expect(s).toContain(`<span class="hb-label">سالم و به‌موقع</span><span class="hb-track" aria-hidden="true"><span class="hb-fill" style="width:50.0%"></span></span><span class="hb-value">${faNumber(2)} <small>(${faPercent(0.5)})</small>`);
    expect(s).toContain(`<span class="hb-label">ناقص یا آسیب‌دیده</span><span class="hb-track" aria-hidden="true"><span class="hb-fill" style="width:25.0%"></span></span><span class="hb-value">${faNumber(1)} <small>(${faPercent(0.25)})</small>`);
    const groupRow = (label: string) => new RegExp(`<th scope="row">${label}<span class="low-note">.*?</tr>`).exec(s)?.[0] ?? '';
    expect(groupRow('فقط «سالم و به‌موقع»')).toContain('<bdi dir="ltr">+۱۰۰</bdi>');
    expect(groupRow('هر مشکلی در ارسال')).toContain('<bdi dir="ltr">−۱۰۰</bdi>');
    expect(groupRow('خیلی دیر')).toContain('<bdi dir="ltr">−۱۰۰</bdi>');
    // KPI: 2 of the 4 who answered had a problem (the one who skipped is not counted as "no problem").
    expect(html).toContain(`<strong class="kpi-value">${faPercent(0.5)}</strong><span class="kpi-sub">${faNumber(2)} از ${faNumber(4)} پاسخ به سؤال ۸</span>`);
  });

  it('«از کجا با ما آشنا شدید؟»: distribution over who answered and the NPS of each source (D157)', async () => {
    await respond({ nps: 10, heard_from: 'friends' });
    await respond({ nps: 9, heard_from: 'friends' });
    await respond({ nps: 3, heard_from: 'google' });
    await respond({ nps: 8, heard_from: 'instagram' });
    await respond({ nps: 7 }); // skipped the question
    const h = flat(section(await get('/admin/dashboard'), 'heard-from'));
    expect(h).toContain(`— ${faNumber(4)} جواب`);
    expect(h).toContain(`<span class="hb-label">دوستان</span><span class="hb-track" aria-hidden="true"><span class="hb-fill" style="width:50.0%"></span></span><span class="hb-value">${faNumber(2)} <small>(${faPercent(0.5)})</small>`);
    const groupRow = (label: string) => new RegExp(`<th scope="row">${label}<span class="low-note">.*?</tr>`).exec(h)?.[0] ?? '';
    expect(groupRow('دوستان')).toContain('<bdi dir="ltr">+۱۰۰</bdi>');
    expect(groupRow('گوگل')).toContain('<bdi dir="ltr">−۱۰۰</bdi>');
  });
});

describe('voice of the customer (spec §6.12, §6.15)', () => {
  it('requested products: normalised, once per response, non-answers skipped; the report shows the top 5', async () => {
    for (const text of [
      'زعفران نیم‌مثقالی، دارچین', 'زعفران نيم مثقالي', 'نه', 'هیچی', 'دارچین و هل', 'زیره', 'فلفل سیاه', 'سماق',
      'زعفران نیم‌مثقالی و زعفران نیم‌مثقالی',
    ]) {
      await respond({ nps: 8, missing_product: text });
    }
    const p = flat(section(await get('/admin/dashboard'), 'products'));
    expect(p).toContain(`${faNumber(7)} نفر محصولی نام برده‌اند`);
    const items = [...p.matchAll(/<span class="hb-label">(.*?)<\/span>.*?<span class="hb-value">(.*?)<\/span>/g)].map((x) => `${x[1]}:${x[2]}`);
    expect(items.slice(0, 2)).toEqual([`زعفران نیم‌مثقالی:${faNumber(3)}`, `دارچین:${faNumber(2)}`]);
    expect(items).toHaveLength(6); // زعفران، دارچین، هل، زیره، فلفل سیاه، سماق
    expect(p).not.toMatch(/hb-label">(نه|هیچی)</);
    const report = await get('/admin/report');
    const top = report.split('۵ محصول درخواستی پرتکرار')[1]!.split('</ol>')[0]!;
    expect(top.match(/<li>/g)).toHaveLength(5);
    expect(top).toContain('<span class="hb-label">زعفران نیم‌مثقالی</span>');
  });

  it('call summary: built from the call-form questions in config, including one added there', async () => {
    await respond({ nps: 2, contact_ok: true });
    await respond({ nps: 4, contact_ok: true });
    await respond({ nps: 6, contact_ok: true });
    const ids = (t.db.prepare('SELECT id FROM responses ORDER BY id').all() as { id: number }[]).map((r) => r.id);
    const save = t.db.prepare("UPDATE responses SET followup_status = 'called', followup_answers = ? WHERE id = ?");
    save.run(JSON.stringify({ order_channel: 'wa', problem_trust: 2, top_product: 'زعفران', visit: 'y' }), ids[0]);
    save.run(JSON.stringify({ order_channel: 'call', problem_trust: 4, top_product: 'زعفران ' }), ids[1]);
    const questions = t.config.survey.followup.questions;
    const extra: FollowupQuestion = { id: 'visit', type: 'choice', label: 'ویزیت حضوری می‌خواید؟', options: [{ id: 'y', label: 'بله' }] };
    questions.push(extra); // the parsed config is shared, so it is removed again below
    try {
      const c = flat(section(await get('/admin/dashboard'), 'calls'));
      expect(c).toContain(`— ${faNumber(2)} تماس با جواب ثبت‌شده`);
      expect(c).toContain(`<span class="hb-label">واتساپ</span><span class="hb-track" aria-hidden="true"><span class="hb-fill" style="width:50.0%">`);
      expect(c).toContain(`میانگین: <strong>${faNumber(3, 1)}</strong> از ۵`);
      expect(c).toContain(`<li>زعفران <small class="muted">(${faNumber(2)} بار)</small></li>`);
      expect(c).toContain('ویزیت حضوری می‌خواید؟');
      expect(c.match(/class="call-item"/g)).toHaveLength(6);
    } finally {
      questions.pop();
    }
  });
});

describe('funnel drop-outs (spec §6.5, D106)', () => {
  it('the last score of sessions that never submitted, overall and by the last page finished', async () => {
    const ev = t.db.prepare('INSERT INTO events (session_id, type, nps, src, created_at) VALUES (?, ?, ?, ?, ?)');
    const at = new Date(t.now()).toISOString();
    for (const [session, steps, nps] of [
      ['s1', ['view', 'started', 'page2_done', 'nps_selected'], 3],
      ['s2', ['view', 'started', 'page2_done', 'nps_selected', 'page3_done'], 8],
      ['s3', ['view', 'started', 'page2_done', 'nps_selected', 'page3_done', 'page4_done'], 10],
      ['s4', ['view', 'started', 'page2_done', 'nps_selected', 'page3_done', 'page4_done', 'submitted'], 9],
      ['s5', ['view'], null],
    ] as const) {
      for (const type of steps) ev.run(session, type, type === 'nps_selected' ? nps : null, 'sms', at);
    }
    const f = flat(section(await get('/admin/dashboard'), 'funnel'));
    expect(f).toContain(`${faNumber(3)} نفر امتیاز دادند ولی ثبت نکردند. میانگین امتیازشان <strong>${faNumber(7, 1)}</strong> از ۱۰ است و NPS آن‌ها <strong><bdi dir="ltr">۰</bdi></strong>`);
    expect(f).toContain(`<th scope="row">فقط امتیاز داد</th><td class="num">${faNumber(1)}</td><td class="num">${faNumber(3, 1)}</td>`);
    expect(f).toContain(`<th scope="row">تا صفحه‌ی ۳</th><td class="num">${faNumber(1)}</td><td class="num">${faNumber(8, 1)}</td>`);
    expect(f).toContain(`<th scope="row">تا صفحه‌ی ۴</th><td class="num">${faNumber(1)}</td><td class="num">${faNumber(10, 1)}</td>`);
  });
});

describe('every section with demo data, and with none', () => {
  it('renders all 15 sections from demo data', async () => {
    seedDemo(t.db, t.config, { now: t.now() });
    const html = await get('/admin/dashboard');
    for (const id of ['campaign', 'funnel', 'why', 'factors', 'matrix', 'shipping', 'heard-from', 'segments', 'voice', 'themes', 'products', 'comments', 'followups', 'calls']) {
      expect(html, id).toContain(`id="${id}"`);
    }
    expect(section(html, 'matrix')).toContain('class="ipa-plot"');
    expect(section(html, 'matrix')).not.toContain('نمونه برای محاسبه‌ی اهمیت کم است'); // 180 responses
  });

  it('an empty dashboard and report render without errors', async () => {
    const html = await get('/admin/dashboard');
    expect(html).toContain('<span class="kpi-label">CSAT کلی</span><strong class="kpi-value">— <small>از ۵</small>');
    expect(html).toContain('هنوز داده‌ی کافی برای ماتریس نیست');
    expect(html).toContain('هنوز کسی محصولی نام نبرده است.');
    expect(html).toContain('هنوز کسی وسط راه نرفته است.');
    expect(html).toContain(`— ${faNumber(0)} تماس با جواب ثبت‌شده`);
    const report = await t.app.inject({ url: '/admin/report', headers: { cookie: auth.cookie } });
    expect(report.statusCode).toBe(200);
    expect(report.body).toContain('هنوز کسی محصولی نام نبرده است.');
  });
});
