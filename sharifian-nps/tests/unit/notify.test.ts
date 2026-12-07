import { describe, expect, it, vi } from 'vitest';
import { createNotifier, formatAlert, type ResponseAlert } from '../../src/services/notify.ts';

const alert: ResponseAlert = {
  nps: 3,
  damaged: false,
  problems: ['خیلی دیر رسید'],
  name: 'رضا',
  company: 'پخش رضا',
  reason: 'ارسال دیر رسید',
  freeComment: 'یه شماره‌ی مستقیم بدید',
  contactOk: true,
  channel: 'پیامک',
  test: false,
};

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('response alert', () => {
  it('formats a short Persian message without the mobile number', () => {
    const text = formatAlert(alert, 'https://nazar.example.com/admin');
    expect(text).toBe(
      [
        '🔴 مشتری ناراضی: امتیاز ۳ از ۱۰',
        'مشتری: رضا — پخش رضا',
        'سفارش آخر: خیلی دیر رسید',
        'دلیل امتیاز: «ارسال دیر رسید»',
        'حرف آخر: «یه شماره‌ی مستقیم بدید»',
        'اجازه‌ی تماس: دارد ✅',
        'کانال: پیامک',
        'پیگیری: https://nazar.example.com/admin',
      ].join('\n'),
    );
    expect(text).not.toMatch(/09\d{9}/);
  });

  it('labels a damaged order with a high score differently and skips empty lines', () => {
    const text = formatAlert(
      { ...alert, nps: 9, damaged: true, problems: ['ناقص یا آسیب‌دیده رسید'], name: null, company: null, reason: null, freeComment: null, test: true },
      'u',
    );
    expect(text.split('\n')).toEqual([
      '🧪 آزمایشی — 📦 مشکل در سفارش: امتیاز ۹ از ۱۰',
      'مشتری: در لیست مشتریان پیدا نشد',
      'سفارش آخر: ناقص یا آسیب‌دیده رسید',
      'اجازه‌ی تماس: دارد ✅',
      'کانال: پیامک',
      'پیگیری: u',
    ]);
  });

  it('cuts very long texts', () => {
    const text = formatAlert({ ...alert, reason: 'ا'.repeat(500) }, 'u');
    expect(text).toContain(`«${'ا'.repeat(400)}…»`);
  });

  it('posts {chat_id, text} to the Bale Bot API, moving chat_id out of the query string', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }));
    const n = createNotifier({
      url: 'https://tapi.bale.ai/bot123:ABC/sendMessage?chat_id=-1009',
      adminUrl: 'https://x/admin',
      log: { warn: vi.fn() },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    n.alert(alert);
    await flush();
    expect(fetchImpl).toHaveBeenCalledOnce();
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe('https://tapi.bale.ai/bot123:ABC/sendMessage');
    expect(JSON.parse(String(init.body))).toEqual({ chat_id: '-1009', text: expect.stringContaining('امتیاز ۳') });
  });

  it('never throws and only logs when the webhook fails or times out', async () => {
    const warn = vi.fn();
    const failing = createNotifier({
      url: 'https://example.invalid/hook',
      adminUrl: 'x',
      log: { warn },
      fetchImpl: (async () => {
        throw new Error('network down');
      }) as unknown as typeof fetch,
    });
    expect(() => failing.alert(alert)).not.toThrow();
    await flush();
    expect(warn).toHaveBeenCalledWith({ err: 'Error: network down' }, 'alert webhook failed');

    const slow = createNotifier({
      url: 'https://example.invalid/hook',
      adminUrl: 'x',
      log: { warn },
      timeoutMs: 20,
      fetchImpl: ((_u: unknown, init: RequestInit) =>
        new Promise((_res, rej) => init.signal?.addEventListener('abort', () => rej(new Error('aborted'))))) as unknown as typeof fetch,
    });
    slow.alert(alert);
    await new Promise((r) => setTimeout(r, 60));
    expect(warn).toHaveBeenLastCalledWith({ err: 'Error: aborted' }, 'alert webhook failed');
  });

  it('is a no-op without a URL', () => {
    expect(() => createNotifier({ url: null, adminUrl: 'x', log: { warn: vi.fn() } }).alert(alert)).not.toThrow();
  });
});
