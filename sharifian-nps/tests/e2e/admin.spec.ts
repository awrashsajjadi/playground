import { expect, test } from '@playwright/test';
import { PAGE, loginAdmin, nextPage, pickScore, rate, uniqueMobile, waitPastMinimumFillTime } from './helpers.ts';

test.skip(({ isMobile }) => isMobile, 'admin flows run on the desktop project');

test('a new answer shows up on the dashboard, and a call is logged on the call page', async ({ page, browser }, info) => {
  // The customer answers in a separate browser context (an admin session would switch the form to test mode).
  const marker = `پیگیری-E2E-${Date.now()}`;
  const mobile = uniqueMobile(info);
  const customer = await browser.newContext({ locale: 'fa-IR' });
  const form = await customer.newPage();
  await form.goto('/?src=bale');
  await nextPage(form); // «شروع»
  await nextPage(form); // «آخرین خرید»
  await nextPage(form); // the first star page is skipped…
  await rate(form, 'r_consistency', 1); // …and the second one gets one star
  for (let n = PAGE.firstRating + 1; n < PAGE.score; n++) await nextPage(form);
  await pickScore(form, 1);
  await nextPage(form);
  await form.click('label[for="lo-damaged_incomplete"]');
  await nextPage(form);
  await form.fill('#free_comment', `${marker} جنس خراب رسید`);
  await form.fill('#mobile', mobile);
  await form.check('#consent input');
  await waitPastMinimumFillTime(form);
  await form.click('[data-submit]');
  await form.waitForURL('**/thanks');
  await customer.close();

  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await loginAdmin(page);
  await page.goto('/admin/dashboard');
  await expect(page.locator('#comments .quote-text', { hasText: marker })).toBeVisible();
  await expect(page.locator('canvas#ch-hist')).toBeVisible();

  const row = page.locator('#followups tr', { has: page.locator(`a[href="tel:${mobile}"]`) });
  await expect(row).toBeVisible();
  await expect(row).toContainText('در انتظار تماس');
  await expect(row).toContainText('ناقص یا آسیب‌دیده');
  await row.getByRole('link', { name: 'ثبت تماس' }).click();

  // The call page: the customer's answers on top, the five call questions below.
  await expect(page.locator('h1')).toHaveText('ثبت تماس: مشتری مچ‌نشده');
  await expect(page.locator('.answers')).toContainText(marker);
  await expect(page.locator('.answers')).toContainText('۱ از ۵');
  await expect(page.locator('select[name="status"]')).toHaveValue('called');
  await page.fill('input[name="a_top_product"]', 'زعفران');
  await page.selectOption('select[name="a_order_channel"]', 'wa');
  await page.selectOption('select[name="a_shipping_info"]', 'partial');
  await page.selectOption('select[name="a_problem_trust"]', '2');
  await page.fill('input[name="a_bigger_order"]', 'ارسال رایگان');
  await page.selectOption('select[name="status"]', 'resolved');
  await page.fill('textarea[name="note"]', 'جنس جایگزین فرستاده شد');
  await page.getByRole('button', { name: 'ذخیره' }).click();

  await page.waitForURL(/\/admin\/dashboard#fu-\d+$/);
  const saved = page.locator('#followups tr', { has: page.locator(`a[href="tel:${mobile}"]`) });
  await expect(saved).toContainText('حل شد');
  await expect(saved).toContainText('تست E2E');
  await expect(saved).toContainText('جنس جایگزین فرستاده شد');

  // The answers land in the call-answers export.
  const csv = await page.request.get('/admin/export/call-answers.csv');
  const text = await csv.text();
  expect(text).toContain(`${mobile},1,`);
  expect(text).toContain('زعفران,واتساپ,تا حدی,۲ از ۵,ارسال رایگان,جنس جایگزین فرستاده شد');

  // Comment wall search narrows to the new answer.
  await page.fill('#wall-search', marker);
  await expect(page.locator('#comments .quote:visible')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('the printable report renders its charts', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await loginAdmin(page);
  await page.goto('/admin/report');
  await expect(page.locator('h1')).toHaveText('گزارش نظرسنجی رضایت مشتریان (NPS)');
  for (const id of ['ch-hist', 'ch-nps', 'ch-daily', 'ch-themes']) {
    await expect(page.locator(`canvas#${id}`)).toBeVisible();
  }
  expect(errors).toEqual([]);
});
