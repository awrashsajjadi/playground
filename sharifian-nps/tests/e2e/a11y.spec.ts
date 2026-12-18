import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { PAGE, RATING_KEYS, expectPage, loginAdmin, nextPage, pickScore, rate, uniqueMobile, waitPastMinimumFillTime } from './helpers.ts';

async function audit(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice']).analyze();
  const blocking = results.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious');
  expect(
    blocking.map((v) => `${label}: [${v.impact}] ${v.id} — ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
    `${label}: no critical/serious axe violations`,
  ).toEqual([]);
  return results.violations;
}

test('all 10 form pages and the thanks page have no critical or serious accessibility violations (axe)', async ({ page }, info) => {
  // Audit the settled state: the step fade-in would otherwise be measured at partial opacity.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await audit(page, 'page 1 (welcome)');
  await nextPage(page);
  await expectPage(page, PAGE.purchase);
  await page.click('label[for="lp-over_1y"]'); // opens «چرا این مدت طولانی از ما خرید نکردی؟!»
  await audit(page, 'page 2 with the lapsed box');
  await nextPage(page);
  for (const [i, key] of RATING_KEYS.entries()) {
    await expectPage(page, PAGE.firstRating + i);
    await rate(page, key, 4);
    await audit(page, `page ${PAGE.firstRating + i} (stars)`);
    await nextPage(page);
  }
  await expectPage(page, PAGE.score);
  await pickScore(page, 5);
  await audit(page, 'score page');
  await nextPage(page);
  await expectPage(page, PAGE.ops);
  await page.click('label[for="lo-bit_late"]');
  await page.click('label[for="hf-friends"]');
  await audit(page, 'order and source page');
  await nextPage(page);
  await expectPage(page, PAGE.last);
  await audit(page, 'last page');
  await page.fill('#mobile', '123');
  await page.click('[data-submit]');
  await expect(page.locator('#mobile-error')).toBeVisible();
  await audit(page, 'last page with an error');
  await page.fill('#mobile', uniqueMobile(info));
  await waitPastMinimumFillTime(page);
  await page.click('[data-submit]');
  await page.waitForURL('**/thanks');
  await audit(page, 'thanks');
});

test('the no-JavaScript single page is accessible too', async ({ page }) => {
  // axe itself needs JavaScript, so the form script is blocked instead. After 8 s the inline fallback (D59) drops the
  // `js` class and the page renders exactly as without JS; the 10 s expect timeout covers that wait.
  await page.route('**/build/form.*.js', (route) => route.abort());
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await expect(page.locator('html')).not.toHaveClass(/\bjs\b/);
  for (let n = 1; n <= PAGE.last; n++) await expect(page.locator(`.step[data-step="${n}"]`)).toBeVisible();
  await audit(page, 'no-JS form');
});

test('every admin page, the dashboard and the printed report have no critical or serious violations (axe)', async ({ page }) => {
  // The E2E server holds the demo data (SEED_DEMO=1), so every dashboard section is audited with content.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/admin/login');
  await audit(page, 'login');
  await loginAdmin(page);
  await audit(page, 'home');
  for (const [path, label] of [
    ['/admin/import', 'customer import'],
    ['/admin/links', 'channel links'],
    ['/admin/dashboard', 'dashboard'],
    ['/admin/report', 'printed report'],
  ] as const) {
    await page.goto(path);
    await audit(page, label);
  }
  await page.goto('/admin/dashboard');
  const call = await page.locator('#followups a.btn').first().getAttribute('href');
  expect(call).toMatch(/^\/admin\/followups\/\d+/);
  await page.goto(call!);
  await audit(page, 'call page');
});
