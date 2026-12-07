// Instant alert to a Bale (or Telegram) bot for a detractor or a damaged order. Fire-and-forget: never blocks
// or breaks a submission. The message carries no mobile number, only a link to the panel (D53).
import { faDigits } from '../core/fa.ts';

export interface ResponseAlert {
  nps: number;
  /** «ناقص یا آسیب‌دیده» was ticked, which alerts even with a high score (D113). */
  damaged: boolean;
  /** Labels of the delivery problems ticked in question 8. */
  problems: string[];
  name: string | null;
  company: string | null;
  reason: string | null;
  freeComment: string | null;
  contactOk: boolean;
  channel: string;
  test: boolean;
}

export interface Notifier {
  alert(alert: ResponseAlert): void;
}

interface Logger {
  warn(obj: object, msg: string): void;
}

export const noopNotifier: Notifier = { alert() {} };

const cut = (text: string, max = 400) => (text.length > max ? `${text.slice(0, max)}…` : text);

export function formatAlert(alert: ResponseAlert, adminUrl: string): string {
  const who = [alert.name, alert.company].filter(Boolean).join(' — ');
  const score = `امتیاز ${faDigits(alert.nps)} از ۱۰`;
  const head = alert.nps <= 6 ? `🔴 مشتری ناراضی: ${score}` : `📦 مشکل در سفارش: ${score}`;
  return [
    `${alert.test ? '🧪 آزمایشی — ' : ''}${head}`,
    `مشتری: ${who || 'در لیست مشتریان پیدا نشد'}`,
    alert.problems.length ? `سفارش آخر: ${alert.problems.join('، ')}` : null,
    alert.reason ? `دلیل امتیاز: «${cut(alert.reason)}»` : null,
    alert.freeComment ? `حرف آخر: «${cut(alert.freeComment)}»` : null,
    `اجازه‌ی تماس: ${alert.contactOk ? 'دارد ✅' : 'ندارد'}`,
    `کانال: ${alert.channel}`,
    `پیگیری: ${adminUrl}`,
  ].filter((line): line is string => line !== null).join('\n');
}

/**
 * DETRACTOR_WEBHOOK_URL = https://tapi.bale.ai/bot<TOKEN>/sendMessage?chat_id=<ID>
 * chat_id moves from the query string into the JSON body (works for Bale and Telegram).
 * Without chat_id the URL is treated as a generic JSON webhook.
 */
export function createNotifier(options: {
  url: string | null;
  adminUrl: string;
  log: Logger;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Notifier {
  if (!options.url) return noopNotifier;
  const target = new URL(options.url);
  const chatId = target.searchParams.get('chat_id');
  target.searchParams.delete('chat_id');
  const doFetch = options.fetchImpl ?? fetch;

  return {
    alert(alert) {
      const text = formatAlert(alert, options.adminUrl);
      const body = chatId ? { chat_id: chatId, text } : { text, ...alert };
      doFetch(target, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(options.timeoutMs ?? 3000),
      })
        .then((res) => {
          if (!res.ok) options.log.warn({ status: res.status }, 'alert webhook rejected');
        })
        .catch((err: unknown) => options.log.warn({ err: String(err) }, 'alert webhook failed'));
    },
  };
}
