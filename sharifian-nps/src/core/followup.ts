// Follow-up call form (spec §5): the questions come from config/survey.fa.json, so staff questions can be
// reworded or added without code. Every answer is optional; only answered questions are stored.
import { charLength, cleanText, type ParseMode } from './answers.ts';
import { faDigits } from './fa.ts';

export type FollowupQuestion =
  | { id: string; type: 'text'; label: string; maxLength?: number }
  | { id: string; type: 'choice'; label: string; options: { id: string; label: string }[] }
  | { id: string; type: 'scale'; label: string; min: number; max: number };

export type FollowupAnswers = Record<string, string | number>;
export type FollowupError = 'invalid' | 'too_long';

export const DEFAULT_TEXT_MAX = 300;

/** Reads answers from a body whose keys are `a_<question id>` (form) or the plain ids inside `answers` (JSON). */
export function validateFollowupAnswers(
  get: (id: string) => unknown,
  questions: readonly FollowupQuestion[],
  mode: ParseMode,
): { ok: true; value: FollowupAnswers } | { ok: false; errors: Record<string, FollowupError> } {
  const value: FollowupAnswers = {};
  const errors: Record<string, FollowupError> = {};
  for (const q of questions) {
    const raw = get(q.id);
    if (raw === undefined || raw === null || raw === '') continue;
    if (q.type === 'text') {
      if (typeof raw !== 'string') errors[q.id] = 'invalid';
      else {
        const text = cleanText(raw);
        if (charLength(text) > (q.maxLength ?? DEFAULT_TEXT_MAX)) errors[q.id] = 'too_long';
        else if (text) value[q.id] = text;
      }
    } else if (q.type === 'choice') {
      if (typeof raw === 'string' && q.options.some((o) => o.id === raw)) value[q.id] = raw;
      else errors[q.id] = 'invalid';
    } else {
      const n = mode === 'json' ? raw : typeof raw === 'string' && /^\d{1,2}$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
      if (typeof n === 'number' && Number.isInteger(n) && n >= q.min && n <= q.max) value[q.id] = n;
      else errors[q.id] = 'invalid';
    }
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, value };
}

/** Parses stored JSON; anything unreadable counts as "no answers". */
export function parseAnswers(json: string | null): FollowupAnswers {
  if (!json) return {};
  try {
    const v = JSON.parse(json) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as FollowupAnswers) : {};
  } catch {
    return {};
  }
}

/** Human-readable answer: choice id → its label, scale as «۴ از ۵», text as is. */
export function answerLabel(q: FollowupQuestion, value: string | number | undefined): string | null {
  if (value === undefined) return null;
  if (q.type === 'choice') return q.options.find((o) => o.id === value)?.label ?? String(value);
  if (q.type === 'scale') return `${faDigits(value)} از ${faDigits(q.max)}`;
  return String(value);
}
