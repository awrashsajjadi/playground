// The Phase 3 dashboard in a real browser, on the demo data the E2E server is seeded with (SEED_DEMO=1).
import { expect, test, type Page } from '@playwright/test';
import { expectNoHorizontalScroll, loginAdmin } from './helpers.ts';

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  return errors;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test('every section renders, charts draw, nothing scrolls sideways, no script errors', async ({ page, isMobile }) => {
  const errors = collectErrors(page);
  await loginAdmin(page);
  await page.goto('/admin/dashboard');

  await expect(page.locator('.kpi-row > .kpi')).toHaveCount(6);
  for (const id of ['ch-hist', 'ch-nps', 'ch-daily', 'ch-themes']) {
    const box = await page.locator(`canvas#${id}`).boundingBox();
    expect(box?.width, id).toBeGreaterThan(150);
  }
  await expect(page.locator('#factors .factors li')).toHaveCount(5);
  await expect(page.locator('#matrix .ipa-pt')).toHaveCount(5);
  await expect(page.locator('#funnel .dropouts')).toContainText('نفر امتیاز دادند ولی ثبت نکردند');
  await expect(page.locator('#shipping .hbars li')).toHaveCount(4);
  await expect(page.locator('#payment .stack-row').first()).toContainText('همه');
  await expect(page.locator('#products .hbars li').first()).toBeVisible();
  await expect(page.locator('#calls .call-item')).toHaveCount(5);
  // The remaining sections of the 15: share bar, channels, segments, comment wall, call queue.
  await expect(page.locator('.segbar')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'عملکرد کانال‌ها' })).toBeVisible();
  await expect(page.locator('#segments .nps-table')).toHaveCount(4);
  await expect(page.locator('#comments .quote').first()).toBeVisible();
  await expect(page.locator('#followups tbody tr').first()).toBeVisible();

  // Phones: the matrix shows numbered dots and a key; desktop: direct labels.
  if (isMobile) {
    await expect(page.locator('#matrix .ipa-label').first()).toBeHidden();
    await expect(page.locator('#matrix .ipa-key')).toBeVisible();
  } else {
    await expect(page.locator('#matrix .ipa-label').first()).toBeVisible();
    await expect(page.locator('#matrix .ipa-key')).toBeHidden();
  }
  await expectNoHorizontalScroll(page);
  expect(errors).toEqual([]);
});

test('matrix: every dot inside the plot; on desktop the direct labels stay inside and never overlap', async ({ page, isMobile }) => {
  await loginAdmin(page);
  await page.goto('/admin/dashboard');
  const plot = (await page.locator('#matrix .ipa-plot').boundingBox())!;
  const dots = await page.locator('#matrix .ipa-dot').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON() as Box));
  for (const d of dots) {
    const cx = d.x + d.width / 2;
    const cy = d.y + d.height / 2;
    expect(cx).toBeGreaterThanOrEqual(plot.x - 1);
    expect(cx).toBeLessThanOrEqual(plot.x + plot.width + 1);
    expect(cy).toBeGreaterThanOrEqual(plot.y - 1);
    expect(cy).toBeLessThanOrEqual(plot.y + plot.height + 1);
  }
  test.skip(isMobile, 'labels are hidden on phones');
  // The server places labels from an estimate of the text width; here the browser measures the real text.
  const labels = await page.locator('#matrix .ipa-label').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON() as Box));
  for (const [i, a] of labels.entries()) {
    expect(a.x, `label ${i} left edge`).toBeGreaterThanOrEqual(plot.x - 2);
    expect(a.x + a.width, `label ${i} right edge`).toBeLessThanOrEqual(plot.x + plot.width + 2);
    for (const [j, b] of labels.entries()) if (j > i) expect(overlaps(a, b), `labels ${i} and ${j}`).toBe(false);
    for (const [j, d] of dots.entries()) if (j !== i) expect(overlaps(a, d), `label ${i} and dot ${j}`).toBe(false);
  }
});

test('a filter narrows every section, and «پاک کردن فیلترها» brings everything back', async ({ page, isMobile }) => {
  test.skip(isMobile, 'filter form flow runs on desktop');
  await loginAdmin(page);
  await page.goto('/admin/dashboard');
  const all = await page.locator('.kpi-hero .kpi-sub').textContent();
  await page.selectOption('select[name="tier"]', 'A');
  await page.getByRole('button', { name: 'اعمال' }).click();
  await page.waitForURL(/tier=A/);
  await expect(page.locator('.kpi-hero .kpi-sub')).not.toHaveText(all ?? '');
  // Payment by tier shows only «همه» and tier A once the filter is on.
  await expect(page.locator('#payment .stack-rows').first().locator('.stack-row')).toHaveCount(2);
  await expect(page.locator('#payment .stack-rows').first()).toContainText('سطح A');
  await page.getByRole('link', { name: 'پاک کردن فیلترها' }).click();
  await expect(page.locator('.kpi-hero .kpi-sub')).toHaveText(all ?? '');
});

test('the printable report: matrix, three priority factors, top 5 products, quotes; A4 width', async ({ page, isMobile }) => {
  test.skip(isMobile, 'the report is an A4 page');
  const errors = collectErrors(page);
  await loginAdmin(page);
  await page.goto('/admin/report');
  await expect(page.locator('.r-ipa .ipa-pt')).toHaveCount(5);
  await expect(page.locator('.r-urgent .priorities li')).toHaveCount(3);
  await expect(page.locator('.r-panel', { hasText: '۵ محصول درخواستی پرتکرار' }).locator('.hbars li')).toHaveCount(5);
  await expect(page.locator('.r-quotes li')).toHaveCount(10);
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.toolbar')).toBeHidden();
  const width = await page.evaluate(() => document.querySelector('.sheet')!.scrollWidth <= document.querySelector('.sheet')!.clientWidth);
  expect(width, 'nothing wider than the A4 sheet').toBe(true);
  expect(errors).toEqual([]);
});
