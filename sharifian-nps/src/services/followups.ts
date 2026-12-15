// Follow-up calls (spec §5): what the call page shows about a response, and saving the call form.
import { RATING_KEYS } from '../core/answers.ts';
import { faDateTime, faFullDateTime } from '../core/date.ts';
import { answerLabel, parseAnswers, validateFollowupAnswers, type FollowupAnswers, type FollowupError } from '../core/followup.ts';
import { CATEGORY_LABELS } from '../core/labels.ts';
import type { AppContext } from '../context.ts';
import type { FollowupStatus, ResponseRow } from '../db/repo.ts';

/** Statuses staff can set after a call (`none` is only the starting state). */
export const CALL_STATUSES = ['todo', 'called', 'resolved', 'unreachable'] as const satisfies readonly FollowupStatus[];

export const NOTE_MAX = 1000;

export function parseList(json: string | null): string[] {
  try {
    const v = JSON.parse(json ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Everything the call page shows about one response, with labels from config. */
export function describeResponse(ctx: Pick<AppContext, 'config'>, r: ResponseRow) {
  const survey = ctx.config.survey;
  const optionLabel = (options: { id: string; label: string }[], id: string) => options.find((o) => o.id === id)?.label ?? id;
  const answers = parseAnswers(r.followup_answers);
  return {
    id: r.id,
    mobile: r.mobile,
    name: r.name,
    company: r.company,
    city: r.city,
    tier: r.value_tier,
    rep: r.sales_rep ?? r.rep,
    customerType: r.customer_type,
    nps: r.nps,
    category: r.category,
    categoryLabel: CATEGORY_LABELS[r.category],
    reason: r.reason,
    ratings: survey.ratings.items.map((item) => ({ label: item.label, value: r[item.key] })),
    lastOrder: parseList(r.last_order).map((id) => optionLabel(survey.lastOrder.options, id)),
    heardFrom: r.heard_from ? optionLabel(survey.heardFrom.options, r.heard_from) : null,
    lastPurchase: r.last_purchase ? optionLabel(survey.lastPurchase.options, r.last_purchase) : null,
    lapsedReason: r.lapsed_reason,
    missingProduct: r.missing_product,
    freeComment: r.free_comment,
    contactOk: r.contact_ok === 1,
    channel: survey.channels[r.src] ?? r.src,
    when: faFullDateTime(r.created_at),
    status: r.followup_status,
    statusLabel: survey.ui.followupStatus[r.followup_status],
    note: r.followup_note,
    by: r.followup_by,
    at: r.followup_at ? faDateTime(r.followup_at) : null,
    answers,
    answerList: survey.followup.questions
      .map((q) => ({ label: q.label, value: answerLabel(q, answers[q.id]) }))
      .filter((a) => a.value !== null),
  };
}

export type FollowupInput = { status: string; note: string; answers: FollowupAnswers | Record<string, unknown> };

export type SaveOutcome =
  | { kind: 'saved'; status: FollowupStatus; note: string | null; by: string; at: string }
  | { kind: 'not_found' }
  | { kind: 'invalid'; errors: Partial<Record<'status' | 'note', string>> & { answers?: Record<string, FollowupError> } };

/**
 * Saves the call form. `get` reads one answer by question id (form: field `a_<id>`, JSON: `answers.<id>`).
 * Unanswered questions are simply not stored; an all-empty form stores no answers (null).
 */
export function saveFollowup(
  ctx: Pick<AppContext, 'config' | 'repo' | 'now'>,
  id: number,
  input: { status: unknown; note: unknown; get: (questionId: string) => unknown; mode: 'json' | 'form'; by: string },
): SaveOutcome {
  const errors: Extract<SaveOutcome, { kind: 'invalid' }>['errors'] = {};
  const status = typeof input.status === 'string' ? input.status : '';
  if (!(CALL_STATUSES as readonly string[]).includes(status)) errors.status = 'invalid';
  const rawNote = typeof input.note === 'string' ? input.note.replace(/[\p{Cc}]/gu, ' ').replace(/ {2,}/g, ' ').trim() : '';
  if ([...rawNote].length > NOTE_MAX) errors.note = 'too_long';
  const answers = validateFollowupAnswers(input.get, ctx.config.survey.followup.questions, input.mode);
  if (!answers.ok) errors.answers = answers.errors;
  if (Object.keys(errors).length || !answers.ok) return { kind: 'invalid', errors };

  const at = ctx.now().toISOString();
  const note = rawNote || null;
  const json = Object.keys(answers.value).length ? JSON.stringify(answers.value) : null;
  const ok = ctx.repo.updateFollowup(id, { status: status as FollowupStatus, note, answers: json, by: input.by, at });
  return ok ? { kind: 'saved', status: status as FollowupStatus, note, by: input.by, at } : { kind: 'not_found' };
}

/** Ratings in a fixed order, for exports. */
export const ratingColumns = (ctx: Pick<AppContext, 'config'>) =>
  RATING_KEYS.map((key) => ({ key, label: ctx.config.survey.ratings.items.find((i) => i.key === key)?.label ?? key }));
