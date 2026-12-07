import { describe, expect, it } from 'vitest';
import { answerLabel, parseAnswers, validateFollowupAnswers, type FollowupQuestion } from '../../src/core/followup.ts';
import { testConfig } from '../helpers.ts';

const QUESTIONS = testConfig().survey.followup.questions;
const byId = (id: string) => QUESTIONS.find((q) => q.id === id) as FollowupQuestion;
const form = (fields: Record<string, unknown>) => validateFollowupAnswers((id) => fields[id], QUESTIONS, 'form');
const json = (fields: Record<string, unknown>) => validateFollowupAnswers((id) => fields[id], QUESTIONS, 'json');

describe('follow-up call questions (spec §5)', () => {
  it('config has the five questions of the spec, in order', () => {
    expect(QUESTIONS.map((q) => [q.id, q.type])).toEqual([
      ['top_product', 'text'], ['order_channel', 'choice'], ['shipping_info', 'choice'], ['problem_trust', 'scale'], ['bigger_order', 'text'],
    ]);
    expect(byId('order_channel').type === 'choice' && byId('order_channel')).toMatchObject({
      options: [
        { id: 'wa', label: 'واتساپ' }, { id: 'tg', label: 'تلگرام' }, { id: 'bale', label: 'بله' }, { id: 'eitaa', label: 'ایتا' },
        { id: 'call', label: 'تماس' }, { id: 'site', label: 'سایت' }, { id: 'visitor', label: 'ویزیتور' },
      ],
    });
    expect(byId('problem_trust')).toMatchObject({ min: 1, max: 5 });
  });

  it('every answer is optional; empty values are not stored', () => {
    expect(form({})).toEqual({ ok: true, value: {} });
    expect(form({ top_product: '', order_channel: '', problem_trust: '', bigger_order: '   ' })).toEqual({ ok: true, value: {} });
  });

  it('form posts: strings in, typed values out', () => {
    expect(form({ top_product: ' زعفران ', order_channel: 'wa', shipping_info: 'partial', problem_trust: '4', bigger_order: 'چک یک‌ماهه' })).toEqual({
      ok: true,
      value: { top_product: 'زعفران', order_channel: 'wa', shipping_info: 'partial', problem_trust: 4, bigger_order: 'چک یک‌ماهه' },
    });
  });

  it('JSON: the scale must be a number', () => {
    expect(json({ problem_trust: 5 })).toEqual({ ok: true, value: { problem_trust: 5 } });
    expect(json({ problem_trust: '5' })).toEqual({ ok: false, errors: { problem_trust: 'invalid' } });
    expect(json({ problem_trust: 4.5 })).toEqual({ ok: false, errors: { problem_trust: 'invalid' } });
  });

  it('reports unknown choices, out-of-range scales, non-text and over-long text', () => {
    expect(form({ order_channel: 'fax', shipping_info: 'maybe', problem_trust: '0', top_product: 'ز'.repeat(201), bigger_order: 'ب'.repeat(300) })).toEqual({
      ok: false,
      errors: { order_channel: 'invalid', shipping_info: 'invalid', problem_trust: 'invalid', top_product: 'too_long' },
    });
    expect(form({ problem_trust: '6' })).toEqual({ ok: false, errors: { problem_trust: 'invalid' } });
    expect(form({ problem_trust: 'x' })).toEqual({ ok: false, errors: { problem_trust: 'invalid' } });
    expect(json({ top_product: 12 })).toEqual({ ok: false, errors: { top_product: 'invalid' } });
  });

  it('parseAnswers never throws on bad stored data', () => {
    expect(parseAnswers(null)).toEqual({});
    expect(parseAnswers('{bad')).toEqual({});
    expect(parseAnswers('[1,2]')).toEqual({});
    expect(parseAnswers('"x"')).toEqual({});
    expect(parseAnswers('{"problem_trust":3}')).toEqual({ problem_trust: 3 });
  });

  it('answerLabel shows what staff chose, in Persian', () => {
    expect(answerLabel(byId('order_channel'), 'visitor')).toBe('ویزیتور');
    expect(answerLabel(byId('order_channel'), 'old_id')).toBe('old_id');
    expect(answerLabel(byId('problem_trust'), 4)).toBe('۴ از ۵');
    expect(answerLabel(byId('top_product'), 'زعفران')).toBe('زعفران');
    expect(answerLabel(byId('top_product'), undefined)).toBeNull();
  });
});
