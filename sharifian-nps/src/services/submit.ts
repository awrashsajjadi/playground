// Survey submission: token → window → rate limit → honeypot → token/timing → validation → duplicate → save → alert.
import { surveyState, type SurveyConfig } from '../config.ts';
import {
  charLength, cleanLine, cleanText, DAMAGED_ID, LAPSED_IDS, parseRating, RATING_KEYS, validateLastOrder,
  type ParseMode, type RatingKey, type Ratings,
} from '../core/answers.ts';
import { ipHash } from '../core/crypto.ts';
import { isPublicIp } from '../core/ip.ts';
import { faDigits } from '../core/fa.ts';
import { normalizeMobile } from '../core/mobile.ts';
import { categorize, isValidScore, type Category } from '../core/nps.ts';
import { responseText, tagThemes } from '../core/themes.ts';
import type { AppContext } from '../context.ts';
import { readFormToken } from './tokens.ts';

/** Spec §3: a submission less than 5 seconds after the form was served is rejected (D101). */
export const MIN_FILL_MS = 5000;

export type FieldName =
  | 'nps' | 'reason' | 'ratings' | 'last_purchase' | 'lapsed_reason' | 'last_order' | 'heard_from' | 'missing_product'
  | 'free_comment' | 'mobile';
export type FieldError = 'required' | 'invalid' | 'too_long' | 'conflict_exclusive' | 'conflict_group';
export type FieldErrors = Partial<Record<FieldName, FieldError>>;

/**
 * The page each field lives on (page 1 is the welcome), so the form can jump to the first problem (D168):
 * 2 last purchase, 3–7 one rating each, 8 the score, 9 order and source, 10 the last page. `reason` and
 * `missing_product` are no longer in the form but are still accepted from older copies of it. A test checks
 * these numbers against the rendered form.
 */
export const FIELD_PAGE: Record<FieldName, number> = {
  last_purchase: 2, lapsed_reason: 2, ratings: 3, nps: 8, reason: 8, last_order: 9, heard_from: 9, missing_product: 9, free_comment: 10, mobile: 10,
};
export const LAST_PAGE = 10;

/** Raw values echoed back into the no-JS form after an error. */
export interface FormValues {
  nps: string;
  reason: string;
  ratings: Record<RatingKey, string>;
  lastOrder: string[];
  heardFrom: string;
  lastPurchase: string;
  lapsedReason: string;
  missingProduct: string;
  freeComment: string;
  mobile: string;
  contactOk: boolean;
}

export interface ValidSubmission {
  nps: number;
  reason: string | null;
  ratings: Ratings;
  lastOrder: string[];
  heardFrom: string | null;
  lastPurchase: string | null;
  /** Kept only with a «six months or more» answer (D167). */
  lapsedReason: string | null;
  missingProduct: string | null;
  freeComment: string | null;
  mobile: string;
  contactOk: boolean;
  src: string;
  rep: string | null;
}

export type SubmitOutcome =
  | { kind: 'created'; id: number; category: Category; test: boolean }
  | { kind: 'duplicate' }
  | { kind: 'not_open' }
  | { kind: 'closed' }
  | { kind: 'rate_limited'; retryAfterSec: number }
  | { kind: 'rejected' }
  | { kind: 'bad_token' }
  | { kind: 'too_fast'; values: FormValues }
  | { kind: 'invalid'; errors: FieldErrors; values: FormValues };

export interface SubmitInput {
  body: Record<string, unknown>;
  /** json = fetch from our JS; form = classic POST without JS (all values are strings). */
  mode: ParseMode;
  /** The address the app sees; only a public one is used for the per-IP limit (D162). */
  ip: string | undefined;
  userAgent: string | undefined;
}

const asString = (v: unknown): string => (typeof v === 'string' ? v : '');
const asList = (v: unknown): string[] =>
  (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]).filter((x): x is string => typeof x === 'string');
const isBlank = (v: unknown) => v === undefined || v === null || v === '';

export function pickChannel(value: unknown, channels: Record<string, string>): string {
  const src = asString(value).trim().toLowerCase();
  return src && Object.hasOwn(channels, src) ? src : 'direct';
}

/** Rep codes: short, printable, no markup. Anything else is dropped rather than rejected. */
export function cleanRep(value: unknown): string | null {
  const rep = asString(value)
    .normalize('NFC')
    .replace(/[^\p{L}\p{M}\p{N} _.-]/gu, '')
    .trim()
    .slice(0, 40);
  return rep || null;
}

function isChecked(v: unknown): boolean {
  return v === true || v === 'on' || v === '1' || v === 'true';
}

function formValues(body: Record<string, unknown>): FormValues {
  const str = (v: unknown) => (typeof v === 'number' ? String(v) : asString(v));
  return {
    nps: str(body.nps),
    reason: asString(body.reason).slice(0, 5000),
    ratings: Object.fromEntries(RATING_KEYS.map((k) => [k, str(body[k])])) as Record<RatingKey, string>,
    lastOrder: asList(body.last_order).slice(0, 10),
    heardFrom: asString(body.heard_from),
    lastPurchase: asString(body.last_purchase),
    lapsedReason: asString(body.lapsed_reason).slice(0, 5000),
    missingProduct: asString(body.missing_product).slice(0, 1000),
    freeComment: asString(body.free_comment).slice(0, 5000),
    mobile: asString(body.mobile).slice(0, 40),
    contactOk: isChecked(body.contact_ok),
  };
}

/** The text shown under a field for an error code (same wording for the JS and the no-JS form). */
export function fieldMessage(survey: SurveyConfig, field: FieldName, code: FieldError): string {
  const ui = survey.ui.errors;
  if (field === 'nps') return ui.nps;
  if (field === 'mobile') return survey.mobile.error;
  if (code === 'conflict_exclusive') return ui.lastOrderOk;
  if (code === 'conflict_group') return ui.lastOrderDelay;
  if (code === 'too_long') {
    const max = field === 'reason' ? survey.reason.maxLength
      : field === 'free_comment' ? survey.freeComment.maxLength
        : field === 'lapsed_reason' ? survey.lastPurchase.lapsed.maxLength
          : survey.missingProduct.maxLength;
    return ui.tooLong.replace('{max}', faDigits(max));
  }
  return ui.generic;
}

export function fieldMessages(survey: SurveyConfig, errors: FieldErrors): Partial<Record<FieldName, string>> {
  const out: Partial<Record<FieldName, string>> = {};
  for (const [field, code] of Object.entries(errors) as [FieldName, FieldError][]) out[field] = fieldMessage(survey, field, code);
  return out;
}

/**
 * Validates all 12 items. Only the score and the mobile are required (spec §3); everything else may be absent.
 * Over-long text is rejected, not cut (D116). Every problem is reported at once.
 */
export function validateFields(
  body: Record<string, unknown>,
  mode: ParseMode,
  survey: SurveyConfig,
): { ok: true; value: ValidSubmission } | { ok: false; errors: FieldErrors; values: FormValues } {
  const values = formValues(body);
  const errors: FieldErrors = {};

  // Question 1: JSON must send an integer; the no-JS form sends "0".."10".
  let nps: number | null = null;
  if (mode === 'json') {
    if (isValidScore(body.nps)) nps = body.nps;
  } else if (/^(10|[0-9])$/.test(asString(body.nps).trim())) {
    nps = Number(asString(body.nps).trim());
  }
  if (nps === null) errors.nps = isBlank(body.nps) ? 'required' : 'invalid';

  const text = (field: 'reason' | 'lapsed_reason' | 'missing_product' | 'free_comment', max: number, singleLine = false): string | null => {
    const raw = body[field];
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== 'string') {
      errors[field] = 'invalid';
      return null;
    }
    const cleaned = singleLine ? cleanLine(raw) : cleanText(raw);
    if (charLength(cleaned) > max) {
      errors[field] = 'too_long';
      return null;
    }
    return cleaned || null;
  };
  const reason = text('reason', survey.reason.maxLength);
  const missingProduct = text('missing_product', survey.missingProduct.maxLength, true);
  const freeComment = text('free_comment', survey.freeComment.maxLength);

  // Questions 3–7.
  const ratings = {} as Ratings;
  for (const key of RATING_KEYS) {
    const parsed = parseRating(body[key], mode);
    ratings[key] = parsed.ok ? parsed.value : null;
    if (!parsed.ok) errors.ratings = 'invalid';
  }

  // Question 8: JSON sends an array; the no-JS form sends one value per ticked box.
  let lastOrder: string[] = [];
  const rawLast = body.last_order;
  if (!isBlank(rawLast)) {
    const items = Array.isArray(rawLast) ? rawLast : mode === 'form' ? [rawLast] : null;
    if (!items || items.some((x) => typeof x !== 'string')) errors.last_order = 'invalid';
    else {
      const checked = validateLastOrder((items as string[]).filter((x) => x !== ''), survey.lastOrder.options);
      if (checked.ok) lastOrder = checked.value;
      else errors.last_order = checked.error;
    }
  }

  // «آخرین باری که از ما خرید کردین کی بوده؟» and, for six months or more, why (D167). A reason sent with a
  // recent answer (typed, then the answer changed) is dropped, not rejected.
  let lastPurchase: string | null = null;
  const rawPurchase = body.last_purchase;
  if (!isBlank(rawPurchase)) {
    if (typeof rawPurchase === 'string' && survey.lastPurchase.options.some((o) => o.id === rawPurchase)) lastPurchase = rawPurchase;
    else errors.last_purchase = 'invalid';
  }
  const lapsedText = text('lapsed_reason', survey.lastPurchase.lapsed.maxLength);
  const lapsedReason = lastPurchase && LAPSED_IDS.includes(lastPurchase) ? lapsedText : null;

  // «از کجا با ما آشنا شدید؟» (D157).
  let heardFrom: string | null = null;
  const rawHeard = body.heard_from;
  if (!isBlank(rawHeard)) {
    if (typeof rawHeard === 'string' && survey.heardFrom.options.some((o) => o.id === rawHeard)) heardFrom = rawHeard;
    else errors.heard_from = 'invalid';
  }

  // Question 12.
  const mobile = normalizeMobile(body.mobile);
  if (!mobile) errors.mobile = asString(body.mobile).trim() ? 'invalid' : 'required';

  if (nps === null || !mobile || Object.keys(errors).length) return { ok: false, errors, values };
  return {
    ok: true,
    value: {
      nps,
      reason,
      ratings,
      lastOrder,
      heardFrom,
      lastPurchase,
      lapsedReason,
      missingProduct,
      freeComment,
      mobile,
      contactOk: values.contactOk,
      src: pickChannel(body.src, survey.channels),
      rep: cleanRep(body.rep),
    },
  };
}

export function submitResponse(ctx: AppContext, input: SubmitInput): SubmitOutcome {
  const { config, repo } = ctx;
  const survey = config.survey;
  const now = ctx.now();
  const nowMs = now.getTime();

  const token = readFormToken(config.sessionSecret, input.body.tk);
  const test = token?.test === true;
  if (!test) {
    const state = surveyState(now, config);
    if (state !== 'open') return { kind: state };
  }

  const ipKey = input.ip ? ipHash(config.sessionSecret, input.ip) : null;
  if (ipKey && isPublicIp(input.ip)) {
    const limit = ctx.submitLimiter.hit(ipKey, nowMs);
    if (!limit.ok) return { kind: 'rate_limited', retryAfterSec: limit.retryAfterSec };
  }

  if (asString(input.body.website).trim() !== '') return { kind: 'rejected' };
  if (!token) return { kind: 'bad_token' };
  if (nowMs - token.issuedAt < MIN_FILL_MS) return { kind: 'too_fast', values: formValues(input.body) };

  const checked = validateFields(input.body, input.mode, survey);
  if (!checked.ok) return { kind: 'invalid', errors: checked.errors, values: checked.values };
  const v = checked.value;

  const category = categorize(v.nps);
  const kind = test ? 'test' : 'live';
  const createdAt = now.toISOString();

  const saved = repo.transaction(() => {
    if (kind === 'live' && repo.hasLiveResponse(v.mobile)) {
      repo.insertDuplicate(v.mobile, v.nps, createdAt);
      return null;
    }
    const customer = repo.findCustomerByMobile(v.mobile) ?? null;
    // Spec §4: a call is due when the customer allowed it, or when a tier-A customer is a detractor (D104).
    const callBack = v.contactOk || (category === 'detractor' && customer?.value_tier === 'A');
    const id = repo.insertResponse({
      mobile: v.mobile,
      customer_id: customer?.id ?? null,
      nps: v.nps,
      category,
      reason: v.reason,
      ...v.ratings,
      last_order: v.lastOrder.length ? JSON.stringify(v.lastOrder) : null,
      heard_from: v.heardFrom,
      last_purchase: v.lastPurchase,
      lapsed_reason: v.lapsedReason,
      missing_product: v.missingProduct,
      free_comment: v.freeComment,
      contact_ok: v.contactOk ? 1 : 0,
      src: v.src,
      rep: v.rep,
      duration_ms: Math.max(0, Math.min(nowMs - token.issuedAt, 86_400_000)),
      ip_hash: ipKey,
      user_agent: input.userAgent?.slice(0, 300) ?? null,
      created_at: createdAt,
      followup_status: callBack ? 'todo' : 'none',
      theme_tags: JSON.stringify(tagThemes(responseText(v.reason, v.freeComment, v.lapsedReason), ctx.themes)),
      kind,
    });
    if (kind === 'live') repo.insertEvent(token.sid, 'submitted', v.src, createdAt);
    return { id, customer };
  });

  if (!saved) return { kind: 'duplicate' };

  // Spec §7: alert on a detractor, or on a damaged / incomplete order whatever the score (D113).
  const damaged = v.lastOrder.includes(DAMAGED_ID);
  if (v.nps <= 6 || damaged) {
    const labels = new Map(survey.lastOrder.options.map((o) => [o.id, o.label]));
    const fine = new Set(survey.lastOrder.options.filter((o) => o.exclusive).map((o) => o.id));
    ctx.notifier.alert({
      nps: v.nps,
      damaged,
      problems: v.lastOrder.filter((id) => !fine.has(id)).map((id) => labels.get(id) ?? id),
      name: saved.customer?.name ?? null,
      company: saved.customer?.company ?? null,
      reason: v.reason,
      freeComment: v.freeComment,
      contactOk: v.contactOk,
      channel: survey.channels[v.src] ?? v.src,
      test,
    });
  }
  return { kind: 'created', id: saved.id, category, test };
}
