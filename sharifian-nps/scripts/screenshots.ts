// Captures the survey and admin screens with Playwright (Chromium) into docs/screenshots/.
// Also reports the form's transferred weight, the form script size, and checks that no external domain is requested.
// The v1 screenshots live in docs/archive/screenshots-v1/.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { chromium, devices, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';
import { seedDemo } from '../src/services/demo.ts';
import { buildClient } from './build-client.ts';
import { startTestServer, TEST_PASSWORD, type RunningServer } from './test-server.ts';

const OUT = fileURLToPath(new URL('../docs/screenshots/', import.meta.url));
const FORM_JS = fileURLToPath(new URL('../public/build/form.js', import.meta.url));

const { defaultBrowserType: _a, ...iphone12 } = devices['iPhone 12'];
const { defaultBrowserType: _b, ...android360 } = devices['Galaxy S8']; // 360 × 740 CSS px

/** A finished window: the "closed" screen and the dashboard demo data (reproducible). */
const PAST = { SURVEY_OPENS_AT: '2026-11-08T08:00:00+03:30', SURVEY_CLOSES_AT: '2026-11-14T23:59:59+03:30' };

/** The real campaign window (spec §1) while it is still ahead, so the "not open yet" screen shows the real date. */
function upcomingWindow(): Record<string, string> {
  const real = Date.parse('2026-12-13T08:00:00+03:30');
  const opens = real > Date.now() ? real : Date.now() + 7 * 86400_000;
  return { SURVEY_OPENS_AT: new Date(opens).toISOString(), SURVEY_CLOSES_AT: new Date(opens + 6 * 86400_000).toISOString() };
}

/** One customer's way through the four pages. */
interface Flow {
  device: string;
  options: BrowserContextOptions;
  nps: number;
  reason: string;
  ratings: Record<string, number>;
  lastOrder: string[];
  heardFrom: string;
  lastPurchase: string;
  lapsedReason?: string;
  missingProduct: string;
  freeComment: string;
  mobile: string;
}

const FLOWS: Flow[] = [
  {
    device: 'android360',
    options: android360,
    nps: 7,
    reason: 'ارسال گاهی دیر می‌رسه؛ اگه زمان تحویل دقیق‌تر بشه ۱۰ می‌دم.',
    ratings: { r_quality: 4, r_consistency: 4, r_ordering: 3, r_sales_team: 5 }, // packaging left empty: every rating is optional
    lastOrder: ['bit_late', 'damaged_incomplete'],
    heardFrom: 'google',
    lastPurchase: 'over_1y',
    lapsedReason: 'یه مدت کارشناس فروش تماس نگرفت و از جای دیگه خرید کردیم.',
    missingProduct: 'زرشک پفکی بسته‌ی یک کیلویی',
    freeComment: 'کارتن‌ها رو محکم‌تر ببندید، دو تا بسته پاره رسید.',
    mobile: '0935-765-4321',
  },
  {
    device: 'iphone12',
    options: iphone12,
    nps: 9,
    reason: 'کیفیت زعفران و ادویه‌ها همیشه یکسانه.',
    ratings: { r_quality: 5, r_consistency: 5, r_ordering: 4, r_sales_team: 4, r_packaging: 3 },
    lastOrder: ['on_time_ok'],
    heardFrom: 'instagram',
    lastPurchase: 'under_1m',
    missingProduct: '',
    freeComment: '',
    mobile: '۰۹۱۲ ۱۲۳ ۴۵۶۷', // Persian digits and spaces are normalised by the server
  },
];

async function shot(page: Page, name: string, fullPage = false): Promise<void> {
  await page.waitForTimeout(200); // fonts and layout settle (motion is reduced, so no step animation)
  await page.screenshot({ path: join(OUT, `${name}.png`), fullPage });
  console.log(`  ✓ ${name}.png`);
}

async function nextPage(page: Page, n: number): Promise<void> {
  await page.locator('.step.is-active [data-next]').click();
  await page.waitForSelector(`.step[data-step="${n}"].is-active`);
}

async function surveyFlow(browser: Browser, server: RunningServer, f: Flow) {
  const context = await browser.newContext({ ...f.options, locale: 'fa-IR', reducedMotion: 'reduce' });
  const page = await context.newPage();
  const external: string[] = [];
  let bytes = 0;
  page.on('request', (req) => {
    if (!req.url().startsWith(server.url)) external.push(req.url());
  });
  page.on('requestfinished', async (req) => {
    const sizes = await req.sizes().catch(() => null);
    if (sizes && !req.url().includes('/api/')) bytes += sizes.responseBodySize + sizes.responseHeadersSize;
  });

  await page.goto(`${server.url}/?src=sms&rep=r01`, { waitUntil: 'networkidle' });
  const loadedAt = Date.now();
  const formBytes = bytes; // the form page as first loaded: HTML, CSS, JS, fonts, logo
  const [scrollWidth, innerWidth] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  await shot(page, `01-page1-welcome-${f.device}`, true);

  await nextPage(page, 2);
  await page.click(`label[for="lp-${f.lastPurchase}"]`);
  if (f.lapsedReason) await page.fill('#lapsed_reason', f.lapsedReason);
  await shot(page, `02-page2-purchase-${f.device}`, true);

  // One star rating per page (pages 3–7).
  let n = 3;
  for (const key of ['r_quality', 'r_consistency', 'r_ordering', 'r_sales_team', 'r_packaging']) {
    await nextPage(page, n);
    const stars = f.ratings[key];
    if (stars) await page.click(`label[for="${key}-${stars}"]`);
    if (key === 'r_quality') await shot(page, `03-page3-stars-${f.device}`, true);
    n++;
  }

  await nextPage(page, 8);
  await page.click(`label[for="nps-${f.nps}"]`);
  await shot(page, `04-page8-score-${f.device}`, true);

  await nextPage(page, 9);
  for (const id of f.lastOrder) await page.click(`label[for="lo-${id}"]`);
  await page.click(`label[for="hf-${f.heardFrom}"]`);
  await shot(page, `05-page9-order-${f.device}`, true);

  await nextPage(page, 10);
  if (f.freeComment) await page.fill('#free_comment', f.freeComment);
  await page.fill('#mobile', f.mobile);
  await page.check('#consent input');
  await shot(page, `06-page10-last-${f.device}`, true);

  // The server rejects submissions made within 5 s of rendering the form (anti-spam).
  await page.waitForTimeout(Math.max(0, loadedAt + 5300 - Date.now()));
  await page.click('[data-submit]');
  await page.waitForURL('**/thanks');
  await shot(page, `07-thanks-${f.device}`, true);

  await context.close();
  return { formBytes, external, scrollWidth, innerWidth };
}

async function login(page: Page, url: string, name: string): Promise<void> {
  await page.goto(`${url}/admin/login`);
  await page.fill('input[name="password"]', TEST_PASSWORD);
  await page.fill('input[name="name"]', name);
  await page.click('button[type="submit"]');
  await page.waitForURL('**/admin');
}

/** A tier-A detractor still waiting for a call, with most questions answered: the typical call page. */
function callPageId(server: RunningServer): number {
  const row =
    (server.db
      .prepare(
        `SELECT r.id FROM responses r JOIN customers c ON c.id = r.customer_id
         WHERE r.category = 'detractor' AND c.value_tier = 'A' AND r.followup_status = 'todo'
           AND r.reason IS NOT NULL AND r.last_order IS NOT NULL AND r.r_quality IS NOT NULL AND r.heard_from IS NOT NULL
         ORDER BY r.id LIMIT 1`,
      )
      .get() as { id: number } | undefined) ??
    (server.db.prepare("SELECT id FROM responses WHERE followup_status <> 'none' ORDER BY id LIMIT 1").get() as { id: number });
  return row.id;
}

async function dashboardShots(browser: Browser): Promise<void> {
  console.log('dashboard and call page (demo data)');
  const server = await startTestServer(PAST);
  seedDemo(server.db, server.config, { now: server.config.closesAt.getTime() }); // whole window, reproducible
  const callId = callPageId(server);

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'fa-IR', reducedMotion: 'reduce' });
  const page = await context.newPage();
  await login(page, server.url, 'مدیر فروش');
  await page.goto(`${server.url}/admin/dashboard`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(600); // charts draw
  await shot(page, '20-dashboard-desktop', true);
  // «چرا؟» on its own: factor means, the matrix, shipping and the source question.
  await page.locator('#why + .cols').screenshot({ path: join(OUT, '26-why-desktop.png') });
  console.log('  ✓ 26-why-desktop.png');
  await page.goto(`${server.url}/admin/report`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(600);
  await shot(page, '21-report-a4', true);
  await page.emulateMedia({ media: 'print' });
  await page.pdf({ path: join(OUT, '21-report-a4.pdf'), format: 'A4', printBackground: true });
  console.log('  ✓ 21-report-a4.pdf');
  await page.emulateMedia({ media: 'screen' });
  await page.goto(`${server.url}/admin/followups/${callId}`, { waitUntil: 'networkidle' });
  await shot(page, '23-call-page-desktop', true);
  await context.close();

  const mobile = await browser.newContext({ ...iphone12, locale: 'fa-IR', reducedMotion: 'reduce' });
  const mp = await mobile.newPage();
  await login(mp, server.url, 'پشتیبانی');
  await mp.goto(`${server.url}/admin/dashboard`, { waitUntil: 'networkidle' });
  await mp.waitForTimeout(600);
  // The KPI cards rather than the filter form, which fills the first screen on a phone.
  await mp.evaluate(() => document.querySelector('.kpi-row')?.scrollIntoView({ block: 'start' }));
  await shot(mp, '22-dashboard-iphone12');
  // «چرا؟» on a phone: factor means, then the matrix with numbered dots and its key (labels hidden).
  await mp.locator('#why + .cols > .col').first().screenshot({ path: join(OUT, '25-why-iphone12.png') });
  console.log('  ✓ 25-why-iphone12.png');
  await mp.goto(`${server.url}/admin/followups/${callId}`, { waitUntil: 'networkidle' });
  await shot(mp, '24-call-page-iphone12', true);
  await mobile.close();
  await server.close();
}

async function stateShot(browser: Browser, env: Record<string, string>, name: string): Promise<void> {
  const server = await startTestServer(env);
  const context = await browser.newContext({ ...android360, locale: 'fa-IR', reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.goto(`${server.url}/`, { waitUntil: 'networkidle' });
  await shot(page, name);
  await context.close();
  await server.close();
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  await buildClient();
  const browser = await chromium.launch();
  if (process.argv.includes('--dashboard-only')) {
    await dashboardShots(browser);
    await browser.close();
    return;
  }
  const server = await startTestServer();
  const report: string[] = [];
  try {
    for (const flow of FLOWS) {
      console.log(`survey on ${flow.device}`);
      const r = await surveyFlow(browser, server, flow);
      report.push(
        `${flow.device}: form page ${(r.formBytes / 1024).toFixed(1)} KB transferred · scrollWidth ${r.scrollWidth} / viewport ${r.innerWidth} · external requests ${r.external.length}`,
      );
    }

    console.log('other form states');
    // A wrong mobile on page 5: the message sits under the field.
    const errCtx = await browser.newContext({ ...android360, locale: 'fa-IR', reducedMotion: 'reduce' });
    const ep = await errCtx.newPage();
    await ep.goto(`${server.url}/?src=wa`, { waitUntil: 'networkidle' });
    for (let n = 2; n <= 8; n++) await nextPage(ep, n);
    await ep.click('label[for="nps-3"]');
    for (const n of [9, 10]) await nextPage(ep, n);
    await ep.fill('#mobile', '0912 123');
    await ep.click('[data-submit]');
    await ep.waitForSelector('#mobile-error', { state: 'visible' });
    await shot(ep, '08-page10-error-android360', true);
    await errCtx.close();

    // The detractor title on desktop, where the 0–10 scale is a single row.
    const desktop = await browser.newContext({ viewport: { width: 1280, height: 820 }, locale: 'fa-IR', reducedMotion: 'reduce' });
    const dp = await desktop.newPage();
    await dp.goto(`${server.url}/?src=bale`, { waitUntil: 'networkidle' });
    for (let n = 2; n <= 5; n++) await nextPage(dp, n);
    await dp.click('label[for="r_ordering-4"]');
    await shot(dp, '09-stars-desktop');
    await desktop.close();

    // Without JavaScript: all five pages on one page, classic POST.
    const nojs = await browser.newContext({ ...android360, javaScriptEnabled: false });
    const np = await nojs.newPage();
    await np.goto(`${server.url}/`, { waitUntil: 'networkidle' });
    await shot(np, '10-no-javascript-android360', true);
    await nojs.close();

    await stateShot(browser, upcomingWindow(), '11-not-open-android360');
    await stateShot(browser, PAST, '12-closed-android360');

    console.log('admin');
    const admin = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'fa-IR', reducedMotion: 'reduce' });
    const ap = await admin.newPage();
    await ap.goto(`${server.url}/admin`, { waitUntil: 'networkidle' });
    await shot(ap, '12-admin-login');
    await ap.fill('input[name="password"]', TEST_PASSWORD);
    await ap.fill('input[name="name"]', 'سارا (پشتیبانی)');
    await ap.click('button[type="submit"]');
    await ap.waitForURL('**/admin');

    const csv = join(tmpdir(), 'customers-demo.csv');
    writeFileSync(
      csv,
      '﻿mobile;name;company;city;province;customer_type;value_tier;sales_rep;first_purchase_date\r\n' +
        '09121234567;علی رضایی;عطاری رضایی;تهران;تهران;عطاری;A;r01;1401/05/12\r\n' +
        '09357654321;مریم احمدی;سوپرمارکت ستاره;مشهد;خراسان رضوی;سوپرمارکت;B;r02;1402/11/03\r\n' +
        '09131112233;حسین کریمی;رستوران شاندیز;اصفهان;اصفهان;رستوران;A;r01;1400/02/20\r\n' +
        '09171234000;زهرا موسوی;پخش نوین;شیراز;فارس;پخش‌کننده;C;r03;1403/07/15\r\n' +
        '0211234567;شماره ثابت;;;;;;;\r\n' +
        '09121234567;تکراری;;;;;;;\r\n',
    );
    await ap.goto(`${server.url}/admin/import`, { waitUntil: 'networkidle' });
    await ap.setInputFiles('#csv-file', csv);
    await ap.click('#csv-preview');
    await ap.waitForSelector('#import-result h2');
    await shot(ap, '13-admin-import-preview', true);
    await ap.click('#import-result button');
    await ap.waitForSelector('#import-result .banner-ok');

    await ap.goto(`${server.url}/admin`, { waitUntil: 'networkidle' });
    await shot(ap, '14-admin-home', true);
    await ap.goto(`${server.url}/admin/links`, { waitUntil: 'networkidle' });
    await shot(ap, '15-admin-links', true);
    await admin.close();

    await dashboardShots(browser);
  } finally {
    await browser.close();
    await server.close();
  }
  const js = readFileSync(FORM_JS);
  report.push(`form.js: ${(js.length / 1024).toFixed(1)} KB raw, ${(gzipSync(js).length / 1024).toFixed(1)} KB gzipped`);
  console.log(`\nsummary\n  ${report.join('\n  ')}`);
}

await main();
