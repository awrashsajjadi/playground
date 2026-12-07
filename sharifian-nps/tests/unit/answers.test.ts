import { describe, expect, it } from 'vitest';
import { charLength, cleanLine, cleanText, LAST_ORDER_IDS, parseRating, validateLastOrder } from '../../src/core/answers.ts';
import { testConfig } from '../helpers.ts';

const OPTIONS = testConfig().survey.lastOrder.options;

describe('parseRating (questions 3–7)', () => {
  it.each([1, 2, 3, 4, 5])('JSON %i is valid', (n) => {
    expect(parseRating(n, 'json')).toEqual({ ok: true, value: n });
  });

  it('a skipped rating is null, never an error', () => {
    expect(parseRating(null, 'json')).toEqual({ ok: true, value: null });
    expect(parseRating(undefined, 'json')).toEqual({ ok: true, value: null });
    expect(parseRating('', 'form')).toEqual({ ok: true, value: null });
    expect(parseRating(undefined, 'form')).toEqual({ ok: true, value: null });
  });

  it.each([[0], [6], [-1], [3.5], ['3'], [''], [true], [Number.NaN], [[3]]])('JSON %j is rejected', (value) => {
    expect(parseRating(value, 'json')).toEqual({ ok: false });
  });

  it('the no-JS form sends strings', () => {
    expect(parseRating('4', 'form')).toEqual({ ok: true, value: 4 });
    expect(parseRating(' 5 ', 'form')).toEqual({ ok: true, value: 5 });
    for (const bad of ['0', '6', '3.5', 'abc', '۳', '1e0', 3]) expect(parseRating(bad, 'form'), String(bad)).toEqual({ ok: false });
  });
});

describe('validateLastOrder (question 8)', () => {
  it('uses exactly the ids the database accepts', () => {
    expect(OPTIONS.map((o) => o.id)).toEqual([...LAST_ORDER_IDS]);
  });

  it.each([
    [[]],
    [['on_time_ok']],
    [['bit_late']],
    [['very_late']],
    [['damaged_incomplete']],
    [['bit_late', 'damaged_incomplete']],
    [['very_late', 'damaged_incomplete']],
  ])('%j is allowed', (input) => {
    expect(validateLastOrder(input, OPTIONS)).toEqual({ ok: true, value: input });
  });

  it('«سالم و به‌موقع» stands alone', () => {
    for (const other of ['bit_late', 'very_late', 'damaged_incomplete']) {
      expect(validateLastOrder(['on_time_ok', other], OPTIONS)).toEqual({ ok: false, error: 'conflict_exclusive' });
      expect(validateLastOrder([other, 'on_time_ok'], OPTIONS)).toEqual({ ok: false, error: 'conflict_exclusive' });
    }
  });

  it('«یه کم دیر» and «خیلی دیر» exclude each other', () => {
    expect(validateLastOrder(['bit_late', 'very_late'], OPTIONS)).toEqual({ ok: false, error: 'conflict_group' });
    expect(validateLastOrder(['very_late', 'damaged_incomplete', 'bit_late'], OPTIONS)).toEqual({ ok: false, error: 'conflict_group' });
  });

  it('unknown ids are invalid; repeats are dropped; the result follows the config order', () => {
    expect(validateLastOrder(['lost'], OPTIONS)).toEqual({ ok: false, error: 'invalid' });
    expect(validateLastOrder(['bit_late', 'lost'], OPTIONS)).toEqual({ ok: false, error: 'invalid' });
    expect(validateLastOrder(['on_time_ok', 'on_time_ok'], OPTIONS)).toEqual({ ok: true, value: ['on_time_ok'] });
    expect(validateLastOrder(['damaged_incomplete', 'bit_late'], OPTIONS)).toEqual({ ok: true, value: ['bit_late', 'damaged_incomplete'] });
  });
});

describe('text answers', () => {
  it('cleanText: unified newlines, no control characters, at most one blank line, trimmed', () => {
    expect(cleanText('  سلام\r\nخوبه\r\n\r\n\r\n\r\nممنون\u0000\u001b ')).toBe('سلام\nخوبه\n\nممنون');
    expect(cleanText('\t')).toBe('');
    expect(cleanText('نیم‌فاصله')).toBe('نیم‌فاصله'); // ZWNJ is kept
  });

  it('cleanLine: question 10 stays on one line', () => {
    expect(cleanLine('زعفران\n  دارچین\tهل')).toBe('زعفران دارچین هل');
  });

  it('charLength counts characters, not UTF-16 units', () => {
    expect(charLength('🙂🙂')).toBe(2);
    expect(charLength('زعفران')).toBe(6);
  });
});
