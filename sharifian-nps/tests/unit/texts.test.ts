// The spec forbids rewording the customer-facing texts («حق رسمی‌تر کردن یا اصلاح نگارشی متن‌ها را نداری»).
// This test pins every text in config/survey.fa.json that comes from PROMPT.md to its exact wording there.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { testConfig } from '../helpers.ts';

const PROMPT = readFileSync(new URL('../../PROMPT.md', import.meta.url), 'utf8');
const s = testConfig().survey;

const TEXTS: [string, string][] = [
  ...s.intro.map((line, i): [string, string] => [`intro[${i}]`, line]),
  ['nps.question', s.nps.question],
  ['nps.lowLabel', s.nps.lowLabel],
  ['nps.highLabel', s.nps.highLabel],
  ['reason.titles.promoter', s.reason.titles.promoter],
  ['reason.titles.passive', s.reason.titles.passive],
  ['reason.titles.detractor', s.reason.titles.detractor],
  ['ratings.title', s.ratings.title],
  ['ratings.hint', s.ratings.hint],
  ...s.ratings.items.map((item): [string, string] => [`ratings.${item.key}`, item.label]),
  ['lastOrder.question', s.lastOrder.question],
  ...s.lastOrder.options.map((o): [string, string] => [`lastOrder.${o.id}`, o.label]),
  ['heardFrom.question', s.heardFrom.question],
  ['lastPurchase.question', s.lastPurchase.question],
  ...s.lastPurchase.options.map((o): [string, string] => [`lastPurchase.${o.id}`, o.label]),
  ['lastPurchase.lapsed.question', s.lastPurchase.lapsed.question],
  ...s.heardFrom.options.map((o): [string, string] => [`heardFrom.${o.id}`, o.label]),
  ['missingProduct.question', s.missingProduct.question],
  ['missingProduct.placeholder', s.missingProduct.placeholder],
  ['freeComment.question', s.freeComment.question],
  ['freeComment.placeholder', s.freeComment.placeholder],
  ['mobile.question', s.mobile.question],
  ['mobile.error', s.mobile.error],
  ['mobile.contactOk', s.mobile.contactOk],
  ['mobile.privacy', s.mobile.privacy],
  ['mobile.submit', s.mobile.submit],
  ['thanks.title', s.thanks.title],
  ['thanks.text', s.thanks.text],
  ['thanks.shopButton', s.thanks.shopButton],
  ['states.notOpen', s.states.notOpen.replace('{date}', '[تاریخ شمسی]')],
  ['states.closed', s.states.closed],
  ['states.duplicate', s.states.duplicate],
  ...s.followup.questions.map((q): [string, string] => [`followup.${q.id}`, q.label]),
];

describe('customer-facing texts are word for word from PROMPT.md', () => {
  it.each(TEXTS)('%s', (_key, text) => {
    expect(text.trim()).toBe(text);
    expect(PROMPT).toContain(text);
  });

  it('the follow-up choices match the spec too', () => {
    for (const q of s.followup.questions) {
      if (q.type !== 'choice') continue;
      const line = PROMPT.split('\n').find((l) => l.includes(`\`${q.id}\``)) ?? '';
      expect(line, q.id).toContain(`(${q.options.map((o) => o.label).join(' / ')})`);
    }
  });
});
