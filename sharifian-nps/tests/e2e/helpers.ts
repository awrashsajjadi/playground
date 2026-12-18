import { expect, type Page, type TestInfo } from '@playwright/test';

export const ADMIN_PASSWORD = 'screenshot-password-123';
export const BALE_URL = 'http://127.0.0.1:4174';

let counter = 0;
/** Unique mobile per test run + project + call (the server allows one response per mobile). */
export function uniqueMobile(info: TestInfo): string {
  counter++;
  const project = ['iphone12', 'android360', 'desktop'].indexOf(info.project.name) + 1;
  const stamp = (Date.now() % 100_000).toString().padStart(5, '0');
  return `0912${project}${stamp}${String(counter % 10)}`;
}

export async function expectNoHorizontalScroll(page: Page): Promise<void> {
  const [scrollWidth, innerWidth] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  expect(scrollWidth, 'page must not scroll horizontally').toBeLessThanOrEqual(innerWidth);
}

/** The server rejects submissions within 5 s of rendering the form (anti-spam), so real-speed tests wait. */
export async function waitPastMinimumFillTime(page: Page): Promise<void> {
  await page.waitForTimeout(5100);
}

/** The form's pages (D168): 1 welcome, 2 last purchase, 3–7 one star rating each, 8 score, 9 order + source, 10 last. */
export const PAGE = { welcome: 1, purchase: 2, firstRating: 3, score: 8, ops: 9, last: 10 } as const;
export const RATING_KEYS = ['r_quality', 'r_consistency', 'r_ordering', 'r_sales_team', 'r_packaging'] as const;
const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

/** The page (1–10; 1 is the welcome) currently shown. */
export const step = (page: Page, n: number) => page.locator(`.step[data-step="${n}"]`);

export async function expectPage(page: Page, n: number): Promise<void> {
  await expect(step(page, n)).toBeVisible();
  for (let other = 1; other <= PAGE.last; other++) if (other !== n) await expect(step(page, other)).toBeHidden();
  // The welcome page shows no count; the 9 question pages read «۱ از ۹» … «۹ از ۹», with the percentage beside it.
  await expect(page.locator('#page-count')).toHaveText(n === 1 ? '' : `${FA_DIGITS[n - 1]} از ۹`);
  await expect(page.locator('#progress-pct')).toHaveText(n === 1 ? '' : `${Math.round(((n - 1) / 9) * 100).toString().replace(/\d/g, (d) => FA_DIGITS[Number(d)]!)}٪`);
  // The bar: a block for every question, the ones before this page green, this page's gold, the rest pale.
  if (n > 1) {
    await expect(page.locator('.progress-seg')).toHaveCount(9);
    await expect(page.locator('.progress-seg.is-done')).toHaveCount(n - 2);
    await expect(page.locator('.progress-seg.is-current')).toHaveCount(1);
  }
}

/** From the welcome page: «شروع», then past «آخرین خرید» and the five star pages to the score page (page 8). */
export async function toScorePage(page: Page): Promise<void> {
  await expectPage(page, 1);
  for (let n = 2; n <= PAGE.score; n++) {
    await nextPage(page);
    await expectPage(page, n);
  }
}

/** Tap star `n` (1–5) on the rating page that is open. */
export async function rate(page: Page, key: (typeof RATING_KEYS)[number], n: number): Promise<void> {
  await page.click(`label[for="${key}-${n}"]`);
  await expect(page.locator(`#${key}-${n}`)).toBeChecked();
}

export async function pickScore(page: Page, score: number): Promise<void> {
  await page.click(`label[for="nps-${score}"]`);
  await expect(page.locator('#nps-' + score)).toBeChecked();
}

export async function nextPage(page: Page): Promise<void> {
  await page.locator('.step.is-active [data-next]').click();
}

export async function prevPage(page: Page): Promise<void> {
  await page.locator('.step.is-active [data-prev]').click();
}

export async function loginAdmin(page: Page): Promise<void> {
  await page.goto('/admin/login');
  await page.fill('input[name="password"]', ADMIN_PASSWORD);
  await page.fill('input[name="name"]', 'تست E2E');
  await page.click('button[type="submit"]');
  await page.waitForURL('**/admin');
}

interface BaleMessage {
  path: string;
  body: { chat_id: string; text: string };
}

/** Alerts the fake Bale API received whose text contains `marker`. */
export async function baleAlerts(marker: string): Promise<BaleMessage[]> {
  const received = (await (await fetch(`${BALE_URL}/received`)).json()) as BaleMessage[];
  return received.filter((r) => r.body?.text?.includes(marker));
}
