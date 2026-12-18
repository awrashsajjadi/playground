import { expect, test } from '@playwright/test';
import {
  PAGE, RATING_KEYS, baleAlerts, expectNoHorizontalScroll, expectPage, nextPage, pickScore, prevPage, rate, step, toScorePage,
  uniqueMobile, waitPastMinimumFillTime,
} from './helpers.ts';

const scenarios = [
  {
    name: 'promoter', score: 10, purchase: 'under_1m', ratings: { r_quality: 5, r_ordering: 4 }, lastOrder: ['on_time_ok'], heard: 'instagram',
    consent: false, alert: false,
  },
  {
    // A damaged order raises the alert even with a good score (spec §7).
    name: 'passive', score: 8, purchase: 'm1_6', ratings: { r_packaging: 2 }, lastOrder: ['bit_late', 'damaged_incomplete'], heard: 'google',
    consent: true, alert: true,
  },
  {
    name: 'detractor', score: 3, purchase: 'over_1y', ratings: { r_consistency: 1, r_sales_team: 2 }, lastOrder: ['very_late'], heard: 'friends',
    consent: true, alert: true,
  },
] as const;

for (const s of scenarios) {
  test(`${s.name}: score ${s.score} → all 10 pages, thanks page${s.alert ? ', Bale alert' : ''}`, async ({ page }, info) => {
    const marker = `E2E-${info.project.name}-${s.name}-${Date.now()}`;
    await page.goto('/?src=wa&rep=r07');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expectPage(page, 1);
    await expect(step(page, 1).locator('.intro')).toContainText('کمتر از دو دقیقه');
    await expect(page.locator('html')).toHaveClass(/on-welcome/);
    await expectNoHorizontalScroll(page);
    await nextPage(page); // «شروع»

    await expectPage(page, 2); // «آخرین خرید»
    await expect(page.locator('html')).not.toHaveClass(/on-welcome/);
    await page.click(`label[for="lp-${s.purchase}"]`);
    await expectNoHorizontalScroll(page);
    await nextPage(page);

    // One star rating per page, in order; the ones this scenario skips are just passed with «بعدی».
    for (const [i, key] of RATING_KEYS.entries()) {
      await expectPage(page, PAGE.firstRating + i);
      await expect(step(page, PAGE.firstRating + i).locator('.stars input')).toHaveCount(5);
      const given = s.ratings as Record<string, number>;
      if (given[key]) await rate(page, key, given[key]);
      await expectNoHorizontalScroll(page);
      await nextPage(page);
    }

    await expectPage(page, PAGE.score);
    await pickScore(page, s.score);
    await expectNoHorizontalScroll(page);
    await nextPage(page);

    await expectPage(page, PAGE.ops);
    for (const id of s.lastOrder) await page.click(`label[for="lo-${id}"]`);
    await page.click(`label[for="hf-${s.heard}"]`);
    await expectNoHorizontalScroll(page);
    await nextPage(page);

    await expectPage(page, PAGE.last);
    await expect(page.locator('textarea:visible')).toHaveCount(1); // one text box on the whole last page (D168)
    await page.fill('#free_comment', `${marker} حرف آخر`);
    await expect(page.locator('#consent input')).not.toBeChecked(); // shown to everyone, unticked
    await page.fill('#mobile', uniqueMobile(info).replace(/^0/, '+98 '));
    if (s.consent) await page.check('#consent input');
    await expectNoHorizontalScroll(page);
    await waitPastMinimumFillTime(page);
    await page.click('[data-submit]');
    await page.waitForURL('**/thanks');
    await expect(page.locator('h1')).toHaveText('ممنونیم 🙏 نظرتون ثبت شد.');
    await expect(page.getByRole('link', { name: 'سری به فروشگاه بزنید' })).toHaveAttribute('href', 'https://sharifianshop.com');
    await expectNoHorizontalScroll(page);

    // The instant Bale alert: a detractor, or a damaged order whatever the score.
    await expect.poll(async () => (await baleAlerts(marker)).length).toBe(s.alert ? 1 : 0);
    if (s.alert) {
      const [alert] = await baleAlerts(marker);
      expect(alert!.path).toBe('/bot123:TEST/sendMessage');
      expect(alert!.body.chat_id).toBe('4242');
      expect(alert!.body.text).toContain(`امتیاز ${s.score === 3 ? '۳' : '۸'} از ۱۰`);
      expect(alert!.body.text).toContain('اجازه‌ی تماس: دارد');
      expect(alert!.body.text).not.toMatch(/09\d{9}/);
    }
  });
}

test('quick path: «شروع», skip everything, only the score, then the mobile and «ثبت نظر»', async ({ page }, info) => {
  await page.goto('/');
  await toScorePage(page);
  await pickScore(page, 9);
  await nextPage(page);
  await expectPage(page, PAGE.ops);
  await nextPage(page);
  await expectPage(page, PAGE.last);
  await page.fill('#mobile', uniqueMobile(info));
  await waitPastMinimumFillTime(page);
  await page.click('[data-submit]');
  await page.waitForURL('**/thanks');
});

test('the score is the only thing that blocks «بعدی»', async ({ page }) => {
  await page.goto('/');
  await toScorePage(page); // the welcome, «آخرین خرید» and the stars never block
  await nextPage(page);
  await expectPage(page, PAGE.score);
  await expect(page.locator('#nps-error')).toHaveText('یه عدد از ۰ تا ۱۰ انتخاب کنید تا بتونیم ادامه بدیم.');
  await pickScore(page, 0);
  await expect(page.locator('#nps-error')).toBeHidden();
  await nextPage(page);
  await expectPage(page, PAGE.ops);
});

test('question 8 chips exclude each other; a second tap clears a star rating and the source answer', async ({ page }) => {
  await page.goto('/');
  await nextPage(page); // «شروع»
  await nextPage(page); // «آخرین خرید»
  await expectPage(page, PAGE.firstRating);

  // Stars: tap 4 → four stars lit; tap 4 again → nothing chosen; tap 2 → two lit.
  const lit = () => page.locator('.step.is-active .stars input:checked ~ label .star').count();
  await page.click('label[for="r_quality-4"]');
  await expect(page.locator('#r_quality-4')).toBeChecked();
  expect(await lit()).toBe(4);
  await page.click('label[for="r_quality-4"]');
  await expect(page.locator('input[name="r_quality"]:checked')).toHaveCount(0);
  expect(await lit()).toBe(0);
  await page.click('label[for="r_quality-2"]');
  await expect(page.locator('#r_quality-2')).toBeChecked();
  expect(await lit()).toBe(2);
  // Star 1 sits at the reading start (right in RTL), star 5 at the left.
  const x = async (n: number) => (await page.locator(`label[for="r_quality-${n}"]`).boundingBox())!.x;
  expect(await x(1)).toBeGreaterThan(await x(5));
  for (let n = PAGE.firstRating; n < PAGE.score; n++) await nextPage(page);
  await expectPage(page, PAGE.score);
  await pickScore(page, 7);
  await nextPage(page);

  // The order page: one option per row, lined up in a single column.
  const boxes = await page.locator(`.step[data-step="${PAGE.ops}"] .chips-col label`).evaluateAll((els) => els.map((el) => el.getBoundingClientRect()));
  expect(boxes).toHaveLength(4);
  for (const b of boxes.slice(1)) {
    expect(b.left).toBeCloseTo(boxes[0]!.left, 0);
    expect(b.width).toBeCloseTo(boxes[0]!.width, 0);
  }
  for (let i = 1; i < boxes.length; i++) expect(boxes[i]!.top).toBeGreaterThan(boxes[i - 1]!.bottom - 1);
  const chip = (id: string) => page.locator(`#lo-${id}`);
  const tap = (id: string) => page.click(`label[for="lo-${id}"]`);
  await tap('on_time_ok');
  await tap('bit_late');
  await expect(chip('on_time_ok')).not.toBeChecked();
  await expect(chip('bit_late')).toBeChecked();
  await tap('very_late');
  await expect(chip('bit_late')).not.toBeChecked();
  await expect(chip('very_late')).toBeChecked();
  await tap('damaged_incomplete');
  await expect(chip('very_late')).toBeChecked(); // combines with a delay
  await expect(chip('damaged_incomplete')).toBeChecked();
  await tap('on_time_ok');
  await expect(page.locator('input[name="last_order"]:checked')).toHaveCount(1);
  await expect(chip('on_time_ok')).toBeChecked();

  await page.click('label[for="hf-google"]');
  await expect(page.locator('#hf-google')).toBeChecked();
  await page.click('label[for="hf-google"]');
  await expect(page.locator('input[name="heard_from"]:checked')).toHaveCount(0);
});

test('«آخرین خرید»: «چرا…؟» opens for six months or more, keeps its text, and is saved with the answer (D167)', async ({ page }, info) => {
  await page.goto('/');
  await nextPage(page); // «شروع»
  await expectPage(page, 2);
  const box = page.locator('#lapsed-block');
  await expect(box).toBeHidden();
  await page.click('label[for="lp-m1_6"]');
  await expect(box).toBeHidden();
  await page.click('label[for="lp-m6_12"]');
  await expect(box).toBeVisible();
  await expect(box.locator('.question')).toHaveText('چرا این مدت طولانی از ما خرید نکردی؟!');
  await page.fill('#lapsed_reason', 'یه مدت مغازه بسته بود');
  await page.click('label[for="lp-under_1m"]');
  await expect(box).toBeHidden();
  await page.click('label[for="lp-over_1y"]');
  await expect(box).toBeVisible();
  await expect(page.locator('#lapsed_reason')).toHaveValue('یه مدت مغازه بسته بود'); // not lost
  await page.click('label[for="lp-over_1y"]'); // a second tap clears the answer…
  await expect(page.locator('input[name="last_purchase"]:checked')).toHaveCount(0);
  await expect(box).toBeHidden(); // …and closes the box
  await page.click('label[for="lp-over_1y"]');
  await toScorePage2(page);
  await pickScore(page, 4);
  await nextPage(page);
  await nextPage(page);
  await page.fill('#mobile', uniqueMobile(info));
  await waitPastMinimumFillTime(page);
  await page.click('[data-submit]');
  await page.waitForURL('**/thanks');
});

/** From «آخرین خرید» (page 2), skipping the five star pages, to the score page. */
async function toScorePage2(page: import('@playwright/test').Page): Promise<void> {
  for (let n = PAGE.purchase; n < PAGE.score; n++) await nextPage(page);
  await expectPage(page, PAGE.score);
}

test('«قبلی» keeps the answers, and a reload restores the draft on the same page', async ({ page }) => {
  await page.goto('/');
  await nextPage(page); // «شروع»
  await page.click('label[for="lp-m6_12"]');
  await page.fill('#lapsed_reason', 'مغازه بسته بود');
  await nextPage(page);
  await rate(page, 'r_quality', 3);
  await nextPage(page);
  await rate(page, 'r_consistency', 5);
  for (let n = PAGE.firstRating + 1; n < PAGE.score; n++) await nextPage(page); // from the second star page to the score
  await pickScore(page, 2);
  await nextPage(page);
  await page.click('label[for="lo-very_late"]');
  await page.click('label[for="hf-friends"]');
  await prevPage(page);
  await expectPage(page, PAGE.score);
  await expect(page.locator('#nps-2')).toBeChecked();
  await pickScore(page, 9); // changing the score changes nothing else
  for (let n = PAGE.score - 1; n >= PAGE.firstRating; n--) await prevPage(page);
  await expectPage(page, PAGE.firstRating);
  await expect(page.locator('#r_quality-3')).toBeChecked();
  await nextPage(page);
  await expect(page.locator('#r_consistency-5')).toBeChecked();
  await prevPage(page);
  await prevPage(page);
  await expectPage(page, PAGE.purchase);
  await expect(page.locator('#lp-m6_12')).toBeChecked();
  await expect(page.locator('#lapsed_reason')).toHaveValue('مغازه بسته بود');
  await toScorePage2(page);
  await nextPage(page);
  await expectPage(page, PAGE.ops);
  await expect(page.locator('#lo-very_late')).toBeChecked();

  await page.reload();
  await expectPage(page, PAGE.ops);
  await expect(page.locator('#lo-very_late')).toBeChecked();
  await expect(page.locator('#hf-friends')).toBeChecked();
  await prevPage(page);
  await expect(page.locator('#nps-9')).toBeChecked();
  await prevPage(page);
  await prevPage(page);
  await prevPage(page);
  await prevPage(page);
  await prevPage(page);
  await expect(page.locator('#lapsed_reason')).toHaveValue('مغازه بسته بود');
});

test('the same mobile cannot answer twice', async ({ page }, info) => {
  const mobile = uniqueMobile(info);
  for (const expected of ['**/thanks', '**/already']) {
    await page.goto('/');
    await toScorePage(page);
    await pickScore(page, 9);
    for (let i = 0; i < 2; i++) await nextPage(page);
    await expectPage(page, PAGE.last);
    await page.fill('#mobile', mobile);
    await waitPastMinimumFillTime(page);
    await page.click('[data-submit]');
    await page.waitForURL(expected);
  }
  await expect(page.locator('h1')).toHaveText('قبلاً ثبت شده');
  await expect(page.locator('.message-text')).toHaveText('شما قبلاً نظرتون رو ثبت کردید، خیلی ممنون!');
});

test('an invalid mobile number is caught before sending', async ({ page }) => {
  await page.goto('/');
  await toScorePage(page);
  await pickScore(page, 7);
  for (let i = 0; i < 2; i++) await nextPage(page);
  await page.fill('#mobile', '021 1234 5678');
  await page.click('[data-submit]');
  await expect(page.locator('#mobile-error')).toHaveText('این شماره درست به نظر نمی‌رسه، یه نگاه دوباره بندازید؟');
  await expect(page.locator('#mobile')).toHaveAttribute('aria-invalid', 'true');
  await expect(page).toHaveURL(/\/$/);
});

test('the full path takes seconds of clicking, with no artificial delay between pages', async ({ page }) => {
  await page.goto('/');
  const started = Date.now();
  await nextPage(page);
  await expectPage(page, PAGE.purchase);
  await page.click('label[for="lp-under_1m"]');
  await nextPage(page);
  for (const [i, key] of RATING_KEYS.entries()) {
    await expectPage(page, PAGE.firstRating + i);
    await rate(page, key, 4);
    await nextPage(page);
  }
  await expectPage(page, PAGE.score);
  await pickScore(page, 8);
  await nextPage(page);
  await expectPage(page, PAGE.ops);
  await page.click('label[for="lo-on_time_ok"]');
  await page.click('label[for="hf-instagram"]');
  await nextPage(page);
  await expectPage(page, PAGE.last);
  const elapsed = Date.now() - started;
  test.info().annotations.push({ type: 'click-through', description: `${elapsed} ms` });
  expect(elapsed).toBeLessThan(8000);
});

test('form page weight stays under 130 KB, its JS under 20 KB, with zero external requests', async ({ page }) => {
  const external: string[] = [];
  let bytes = 0;
  let jsBytes = 0;
  page.on('request', (req) => {
    if (!req.url().startsWith('http://127.0.0.1:4173')) external.push(req.url());
  });
  page.on('requestfinished', async (req) => {
    const sizes = await req.sizes().catch(() => null);
    if (!sizes || req.url().includes('/api/')) return;
    bytes += sizes.responseBodySize + sizes.responseHeadersSize;
    if (req.url().endsWith('.js')) jsBytes += (await (await req.response())?.body())?.length ?? 0;
  });
  await page.goto('/?src=sms', { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForLoadState('networkidle');
  expect(external).toEqual([]);
  test.info().annotations.push({ type: 'page-weight', description: `${(bytes / 1024).toFixed(1)} KB; JS ${(jsBytes / 1024).toFixed(1)} KB` });
  expect(bytes, `${(bytes / 1024).toFixed(1)} KB transferred`).toBeLessThan(130 * 1024);
  expect(jsBytes, `${(jsBytes / 1024).toFixed(1)} KB of JavaScript`).toBeGreaterThan(0);
  expect(jsBytes).toBeLessThan(20 * 1024);
});

test.describe('desktop only', () => {
  test.skip(({ isMobile }) => isMobile, 'keyboard / no-JS checks run on the desktop project');

  test('keyboard: Enter moves on, Space and Delete set and clear a star, arrows choose a score without jumping', async ({ page }) => {
    await page.goto('/');
    await page.focus('.step.is-active [data-next]');
    await page.keyboard.press('Enter'); // «شروع»
    await expectPage(page, PAGE.purchase);
    await expect(step(page, PAGE.purchase)).toBeFocused();
    await nextPage(page);
    await expectPage(page, PAGE.firstRating);

    await page.focus('#r_quality-3');
    await page.keyboard.press('Space');
    await expect(page.locator('#r_quality-3')).toBeChecked();
    await page.keyboard.press('Delete');
    await expect(page.locator('input[name="r_quality"]:checked')).toHaveCount(0);
    for (let n = PAGE.firstRating; n < PAGE.score; n++) await nextPage(page);

    await page.focus('#nps-0');
    await page.keyboard.press('ArrowDown'); // next radio in the group
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(300);
    await expectPage(page, PAGE.score); // choosing a score never jumps to the next page
    await expect(page.locator('#nps-2')).toBeChecked();
    await page.keyboard.press('Enter');
    await expectPage(page, PAGE.ops);
    await expect(step(page, PAGE.ops)).toBeFocused();
  });

  test('the paged form outlives the 8-second no-JS fallback timer (D59)', async ({ page }) => {
    // The inline script drops to the one-page layout after 8 s unless the form script reports that it runs.
    await page.goto('/');
    await nextPage(page);
    await page.waitForTimeout(8500);
    await expect(page.locator('html')).toHaveClass(/\bjs\b/);
    await expectPage(page, PAGE.purchase);
  });

  test('submitting too fast shows a friendly message, then succeeds', async ({ page }, info) => {
    await page.goto('/');
    await toScorePage(page);
    await pickScore(page, 10);
    for (let i = 0; i < 2; i++) await nextPage(page);
    await page.fill('#mobile', uniqueMobile(info));
    await page.click('[data-submit]');
    await expect(page.locator('#form-error')).toHaveText('یه کم زود بود! چند ثانیه صبر کنید و دوباره «ثبت نظر» رو بزنید.');
    await waitPastMinimumFillTime(page);
    await page.click('[data-submit]');
    await page.waitForURL('**/thanks');
  });

  test('works without JavaScript: one long page, classic POST, server-side errors', async ({ browser }, info) => {
    const context = await browser.newContext({ javaScriptEnabled: false, locale: 'fa-IR' });
    const page = await context.newPage();
    await page.goto('/?src=call');
    for (let n = 1; n <= PAGE.last; n++) await expect(step(page, n)).toBeVisible();
    await expect(page.locator('[data-next]').first()).toBeHidden(); // «شروع» needs JavaScript
    await expect(page.locator('.progress')).toBeHidden(); // the bar needs JavaScript too
    await expect(page.locator('textarea:visible')).toHaveCount(2); // the comment, and «چرا…؟» (always shown without JavaScript)
    await page.click('label[for="nps-6"]'); // native label activation, no JS involved
    await page.click('label[for="r_quality-4"]');
    await page.click('label[for="lo-on_time_ok"]');
    await page.click('label[for="lo-bit_late"]'); // not prevented without JS…
    await page.fill('#mobile', uniqueMobile(info));
    await page.check('#consent input');
    await waitPastMinimumFillTime(page);
    await page.click('[data-submit]');
    // …so the server catches it and re-renders with the answers kept.
    await expect(page.locator('#last_order-error')).toHaveText('«سالم و به‌موقع» با گزینه‌های دیگه جور درنمیاد؛ یکی‌شون رو بردارید.');
    await expect(page.locator('#nps-6')).toBeChecked();
    await expect(page.locator('#r_quality-4')).toBeChecked();
    await page.click('label[for="lo-on_time_ok"]'); // untick
    await waitPastMinimumFillTime(page);
    await page.click('[data-submit]');
    await page.waitForURL('**/thanks');
    await context.close();
  });
});
