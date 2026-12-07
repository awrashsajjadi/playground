import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { expectPage, nextPage, pickScore, uniqueMobile, waitPastMinimumFillTime } from './helpers.ts';

async function audit(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice']).analyze();
  const blocking = results.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious');
  expect(
    blocking.map((v) => `${label}: [${v.impact}] ${v.id} — ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
    `${label}: no critical/serious axe violations`,
  ).toEqual([]);
  return results.violations;
}

test('all 4 form pages and the thanks page have no critical or serious accessibility violations (axe)', async ({ page }, info) => {
  // Audit the settled state: the step fade-in would otherwise be measured at partial opacity.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await audit(page, 'page 1');
  await pickScore(page, 5);
  await audit(page, 'page 1 with question 2');
  await nextPage(page);
  await expectPage(page, 2);
  await page.click('label[for="r_quality-4"]');
  await audit(page, 'page 2');
  await nextPage(page);
  await expectPage(page, 3);
  await page.click('label[for="lo-bit_late"]');
  await audit(page, 'page 3');
  await nextPage(page);
  await expectPage(page, 4);
  await audit(page, 'page 4');
  await page.fill('#mobile', '123');
  await page.click('[data-submit]');
  await expect(page.locator('#mobile-error')).toBeVisible();
  await audit(page, 'page 4 with an error');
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
  for (const n of [1, 2, 3, 4]) await expect(page.locator(`.step[data-step="${n}"]`)).toBeVisible();
  await audit(page, 'no-JS form');
});
