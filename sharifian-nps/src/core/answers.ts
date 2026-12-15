// The fixed answer ids of the v2 questionnaire and their validation. Ids are tied to database columns and
// CHECK constraints, so config may relabel them but never rename them (config.ts enforces the sets).

export const RATING_KEYS = ['r_quality', 'r_consistency', 'r_ordering', 'r_sales_team', 'r_packaging'] as const;
export type RatingKey = (typeof RATING_KEYS)[number];
export type Ratings = Record<RatingKey, number | null>;

export const LAST_ORDER_IDS = ['on_time_ok', 'bit_late', 'very_late', 'damaged_incomplete'] as const;
/** Ticking this option sends the instant alert even with a high score (spec §7). */
export const DAMAGED_ID = 'damaged_incomplete';

/** «از کجا با ما آشنا شدید؟» (owner's change, D157). */
export const HEARD_FROM_IDS = ['instagram', 'google', 'friends', 'other'] as const;
/** «آخرین باری که از ما خرید کردین کی بوده؟» (owner's change, D167). */
export const LAST_PURCHASE_IDS = ['under_1m', 'm1_6', 'm6_12', 'over_1y'] as const;
/** The answers that open «چرا این مدت طولانی از ما خرید نکردی؟!» (six months or more, D167). */
export const LAPSED_IDS: readonly string[] = ['m6_12', 'over_1y'];

export interface OptionDef {
  id: string;
  label: string;
  /** Cannot be combined with any other option (e.g. «سالم و به‌موقع»). */
  exclusive?: boolean;
  /** At most one option per group (e.g. «یه کم دیر» / «خیلی دیر»). */
  group?: string;
}

export type ParseMode = 'json' | 'form';

/**
 * A 1–5 rating. Missing → null (every rating is optional). JSON must send an integer; the no-JS form sends
 * strings, where "" means "not answered". 0, 6, decimals and (in JSON) strings are rejected.
 */
export function parseRating(value: unknown, mode: ParseMode): { ok: true; value: number | null } | { ok: false } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (mode === 'json') {
    return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 5
      ? { ok: true, value }
      : { ok: false };
  }
  if (typeof value !== 'string') return { ok: false };
  const v = value.trim();
  if (v === '') return { ok: true, value: null };
  return /^[1-5]$/.test(v) ? { ok: true, value: Number(v) } : { ok: false };
}

export type LastOrderError = 'invalid' | 'conflict_exclusive' | 'conflict_group';

/**
 * Question 8 rules: an `exclusive` option stands alone; options sharing a `group` exclude each other; anything
 * else combines. Unknown ids are invalid, repeats are ignored, and the result follows the config order.
 */
export function validateLastOrder(
  input: readonly string[],
  options: readonly OptionDef[],
): { ok: true; value: string[] } | { ok: false; error: LastOrderError } {
  const known = new Set(options.map((o) => o.id));
  if (input.some((id) => !known.has(id))) return { ok: false, error: 'invalid' };
  const chosen = options.filter((o) => input.includes(o.id));
  if (chosen.length > 1 && chosen.some((o) => o.exclusive)) return { ok: false, error: 'conflict_exclusive' };
  const groups = new Set<string>();
  for (const o of chosen) {
    if (!o.group) continue;
    if (groups.has(o.group)) return { ok: false, error: 'conflict_group' };
    groups.add(o.group);
  }
  return { ok: true, value: chosen.map((o) => o.id) };
}

/** Text answers: unified newlines, no control characters, at most one blank line in a row. */
export function cleanText(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Single-line answers (question 10): newlines and tabs become spaces. */
export function cleanLine(value: string): string {
  return cleanText(value).replace(/\s*\n\s*/g, ' ').replace(/\t/g, ' ').replace(/ {2,}/g, ' ');
}

/** Length in characters as people count them (an emoji is one, not two UTF-16 units). */
export const charLength = (value: string): number => [...value].length;
