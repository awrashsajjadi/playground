import { expect, type Page, type TestInfo } from '@playwright/test';

export const ADMIN_PASSWORD = 'screenshot-password-123';
export const BALE_URL = 'http://127.0.0.1:4174';

/** Question 2 titles from spec §3 (they follow the score). */
export const TITLES = {
  promoter: 'چی باعث شده از ما راضی باشید؟',
  passive: 'چی کار کنیم که دفعه‌ی بعد ۱۰ بدید؟',
  detractor: 'کجا کم گذاشتیم؟ رک بگید، کمک‌مون می‌کنه.',
};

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

/** The page (1–5; 1 is the welcome) currently shown. */
export const step = (page: Page, n: number) => page.locator(`.step[data-step="${n}"]`);

export async function expectPage(page: Page, n: number): Promise<void> {
  await expect(step(page, n)).toBeVisible();
  for (const other of [1, 2, 3, 4, 5].filter((x) => x !== n)) await expect(step(page, other)).toBeHidden();
  // The welcome page shows no count; the 4 question pages read «۱ از ۴» … «۴ از ۴».
  await expect(page.locator('#page-count')).toHaveText(n === 1 ? '' : `${'۰۱۲۳۴'[n - 1]} از ۴`);
}

/** From the welcome page: «شروع», then past the 1–5 ratings to the score page (page 3). */
export async function toScorePage(page: Page): Promise<void> {
  await expectPage(page, 1);
  await nextPage(page);
  await expectPage(page, 2);
  await nextPage(page);
  await expectPage(page, 3);
}

export async function pickScore(page: Page, score: number): Promise<void> {
  await page.click(`label[for="nps-${score}"]`);
  await expect(page.locator('#nps-' + score)).toBeChecked();
  await expect(page.locator('#reason-block')).toBeVisible();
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
