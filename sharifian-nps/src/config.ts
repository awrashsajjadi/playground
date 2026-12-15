// Environment + JSON config loading with clear, all-at-once validation errors.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HEARD_FROM_IDS, LAST_ORDER_IDS, LAST_PURCHASE_IDS, RATING_KEYS, type OptionDef, type RatingKey } from './core/answers.ts';
import { tehranDayKey } from './core/date.ts';
import type { FollowupQuestion } from './core/followup.ts';
import type { ThemeDef } from './core/themes.ts';

export const FOLLOWUP_STATUSES_ALL = ['none', 'todo', 'called', 'resolved', 'unreachable'] as const;
export type FollowupStatus = (typeof FOLLOWUP_STATUSES_ALL)[number];

export const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export interface SurveyConfig {
  brand: { name: string; shopUrl: string };
  meta: { title: string; description: string };
  /** One to four short lines on the welcome page, under the logo. */
  intro: string[];
  nps: { question: string; lowLabel: string; highLabel: string };
  /** Question 2: its title depends on the score. */
  reason: { titles: { promoter: string; passive: string; detractor: string }; rows: number; maxLength: number };
  /** `short`: the factor's name on the dashboard and report (optional; falls back to the label). */
  ratings: { title: string; hint: string; items: { key: RatingKey; label: string; short?: string }[] };
  lastOrder: { question: string; options: OptionDef[] };
  heardFrom: { question: string; options: OptionDef[] };
  /** Page 2, above the ratings; `lapsed` opens for the long-ago options (D167). */
  lastPurchase: { question: string; options: OptionDef[]; lapsed: { question: string; rows: number; maxLength: number } };
  missingProduct: { question: string; placeholder: string; maxLength: number };
  freeComment: { question: string; placeholder: string; rows: number; maxLength: number };
  mobile: { question: string; error: string; contactOk: string; privacy: string; submit: string };
  thanks: { title: string; text: string; shopButton: string };
  states: { notOpen: string; closed: string; duplicate: string };
  /** src code → Persian label. Must contain "direct". */
  channels: Record<string, string>;
  /** Optional rep code → display name. */
  reps: Record<string, string>;
  followup: { questions: FollowupQuestion[] };
  /** Texts the spec does not give (buttons, errors, page titles); written in the same tone, editable. */
  ui: {
    progress: string;
    start: string;
    next: string;
    prev: string;
    submitting: string;
    mobilePlaceholder: string;
    reasonFallbackTitle: string;
    testBanner: string;
    states: { notOpenTitle: string; closedTitle: string; duplicateTitle: string; errorTitle: string; notFound: string };
    errors: {
      nps: string; tooLong: string; lastOrderOk: string; lastOrderDelay: string;
      tooFast: string; network: string; generic: string; rateLimited: string;
    };
    followupStatus: Record<FollowupStatus, string>;
  };
}

export type AppEnv = 'production' | 'development' | 'test';

export interface AppConfig {
  env: AppEnv;
  port: number;
  host: string;
  databasePath: string;
  adminPassword: string;
  sessionSecret: string;
  opensAt: Date;
  closesAt: Date;
  publicBaseUrl: string;
  /** URL path the app lives under, e.g. "/nazar" on a WordPress domain (D165); "" at a domain's root. */
  basePath: string;
  webhookUrl: string | null;
  rateLimitPerHour: number;
  trustProxy: boolean | number | string;
  configDir: string;
  backupDir: string;
  survey: SurveyConfig;
  themes: ThemeDef[];
  /** Question-10 answers that name no product («نه»، «هیچی»…), from themes.json (D111). */
  productStopwords: string[];
  warnings: string[];
}

export class ConfigError extends Error {
  override name = 'ConfigError';
}

const REQUIRED_TEXTS = [
  'brand.name', 'brand.shopUrl', 'meta.title', 'meta.description',
  'nps.question', 'nps.lowLabel', 'nps.highLabel',
  'reason.titles.promoter', 'reason.titles.passive', 'reason.titles.detractor',
  'ratings.title', 'ratings.hint', 'lastOrder.question', 'heardFrom.question', 'lastPurchase.question', 'lastPurchase.lapsed.question',
  'missingProduct.question', 'missingProduct.placeholder', 'freeComment.question', 'freeComment.placeholder',
  'mobile.question', 'mobile.error', 'mobile.contactOk', 'mobile.privacy', 'mobile.submit',
  'thanks.title', 'thanks.text', 'thanks.shopButton', 'states.notOpen', 'states.closed', 'states.duplicate',
  'ui.progress', 'ui.start', 'ui.next', 'ui.prev', 'ui.submitting', 'ui.mobilePlaceholder', 'ui.reasonFallbackTitle',
  'ui.testBanner',
  'ui.states.notOpenTitle', 'ui.states.closedTitle', 'ui.states.duplicateTitle', 'ui.states.errorTitle', 'ui.states.notFound',
  'ui.errors.nps', 'ui.errors.tooLong', 'ui.errors.lastOrderOk', 'ui.errors.lastOrderDelay', 'ui.errors.tooFast',
  'ui.errors.network', 'ui.errors.generic', 'ui.errors.rateLimited',
  ...FOLLOWUP_STATUSES_ALL.map((st) => `ui.followupStatus.${st}`),
];

/** [path, min, max] for the numeric settings. */
const LIMITS: [string, number, number][] = [
  ['reason.maxLength', 1, 5000], ['reason.rows', 1, 12],
  ['missingProduct.maxLength', 1, 1000],
  ['freeComment.maxLength', 1, 5000], ['freeComment.rows', 1, 12],
  ['lastPurchase.lapsed.maxLength', 1, 5000], ['lastPurchase.lapsed.rows', 1, 12],
];

const ID = /^[a-z0-9_]{1,32}$/;

function readJson(path: string, errors: string[]): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    errors.push(`خواندن ${path} ممکن نشد: ${(err as Error).message}`);
    return null;
  }
}

function pathValue(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>(
    (cur, key) => (cur && typeof cur === 'object' ? (cur as Record<string, unknown>)[key] : undefined),
    obj,
  );
}

function isStringMap(v: unknown): v is Record<string, string> {
  return !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((x) => typeof x === 'string');
}

/** Option lists whose ids are fixed by the database: labels may change, ids may not. */
function checkOptions(raw: unknown, path: string, ids: readonly string[], errors: string[], file: string): void {
  const options = pathValue(raw, path);
  if (!Array.isArray(options)) {
    errors.push(`${file}: ${path} باید لیست باشد.`);
    return;
  }
  const seen = options.map((o: { id?: unknown; label?: unknown; exclusive?: unknown; group?: unknown }) => {
    if (typeof o?.label !== 'string' || !o.label.trim()) errors.push(`${file}: برچسب گزینه‌ی «${String(o?.id)}» در ${path} خالی است.`);
    if (o?.exclusive !== undefined && typeof o.exclusive !== 'boolean') errors.push(`${file}: exclusive در ${path} باید true یا false باشد.`);
    if (o?.group !== undefined && (typeof o.group !== 'string' || !ID.test(o.group))) errors.push(`${file}: group در ${path} نامعتبر است.`);
    return String(o?.id);
  });
  const want = [...ids].sort().join(',');
  if ([...seen].sort().join(',') !== want) {
    errors.push(`${file}: شناسه‌های ${path} باید دقیقاً ${ids.join('، ')} باشند (برچسب‌ها آزادند، شناسه‌ها به دیتابیس گره خورده‌اند).`);
  }
}

function checkFollowupQuestions(raw: unknown, errors: string[], file: string): void {
  const questions = pathValue(raw, 'followup.questions');
  if (!Array.isArray(questions)) {
    errors.push(`${file}: followup.questions باید لیست باشد.`);
    return;
  }
  const ids = new Set<string>();
  questions.forEach((q: Record<string, unknown> | null, i: number) => {
    const name = `followup.questions[${i + 1}]`;
    if (typeof q?.id !== 'string' || !ID.test(q.id)) errors.push(`${file}: شناسه‌ی ${name} نامعتبر است (فقط a-z، 0-9 و _).`);
    else if (ids.has(q.id)) errors.push(`${file}: شناسه‌ی سؤال تماس «${q.id}» تکراری است.`);
    else ids.add(q.id);
    if (typeof q?.label !== 'string' || !q.label.trim()) errors.push(`${file}: متن ${name} خالی است.`);
    if (q?.type === 'text') {
      if (q.maxLength !== undefined && !(Number.isInteger(q.maxLength) && (q.maxLength as number) >= 1 && (q.maxLength as number) <= 2000)) {
        errors.push(`${file}: maxLength در ${name} باید عدد صحیح ۱ تا ۲۰۰۰ باشد.`);
      }
    } else if (q?.type === 'choice') {
      const options = q.options;
      const optionIds = Array.isArray(options) ? options.map((o: { id?: unknown }) => o?.id) : [];
      if (!Array.isArray(options) || options.length === 0) errors.push(`${file}: ${name} گزینه ندارد.`);
      else if (optionIds.some((id) => typeof id !== 'string' || !ID.test(id)) || new Set(optionIds).size !== optionIds.length) {
        errors.push(`${file}: شناسه‌ی گزینه‌های ${name} نامعتبر یا تکراری است.`);
      } else if (options.some((o: { label?: unknown }) => typeof o?.label !== 'string' || !o.label.trim())) {
        errors.push(`${file}: برچسب یکی از گزینه‌های ${name} خالی است.`);
      }
    } else if (q?.type === 'scale') {
      const ok = Number.isInteger(q.min) && Number.isInteger(q.max) && (q.min as number) >= 0 && (q.max as number) <= 10 && (q.min as number) < (q.max as number);
      if (!ok) errors.push(`${file}: ${name} باید min و max صحیح بین ۰ و ۱۰ داشته باشد (min کمتر از max).`);
    } else {
      errors.push(`${file}: نوع ${name} باید text، choice یا scale باشد.`);
    }
  });
}

export function validateSurveyConfig(raw: unknown, errors: string[], file = 'survey.fa.json'): SurveyConfig | null {
  if (!raw || typeof raw !== 'object') {
    errors.push(`${file}: باید یک شیء JSON باشد.`);
    return null;
  }
  const before = errors.length;
  for (const path of REQUIRED_TEXTS) {
    const v = pathValue(raw, path);
    if (typeof v !== 'string' || v.trim() === '') errors.push(`${file}: متن «${path}» خالی است یا وجود ندارد.`);
  }
  for (const [path, min, max] of LIMITS) {
    const v = pathValue(raw, path);
    if (!Number.isInteger(v) || (v as number) < min || (v as number) > max) errors.push(`${file}: ${path} باید عدد صحیح ${min} تا ${max} باشد.`);
  }
  const intro = pathValue(raw, 'intro');
  if (!Array.isArray(intro) || intro.length < 1 || intro.length > 4 || intro.some((l) => typeof l !== 'string' || !l.trim())) {
    errors.push(`${file}: intro باید لیستی از ۱ تا ۴ خط متن باشد.`);
  }
  const items = pathValue(raw, 'ratings.items');
  if (!Array.isArray(items)) errors.push(`${file}: ratings.items باید لیست باشد.`);
  else {
    if (items.some((it: { label?: unknown }) => typeof it?.label !== 'string' || !it.label.trim())) {
      errors.push(`${file}: متن یکی از ردیف‌های ratings.items خالی است.`);
    }
    if (items.some((it: { short?: unknown }) => it?.short !== undefined && (typeof it.short !== 'string' || !it.short.trim() || it.short.length > 24))) {
      errors.push(`${file}: short در ratings.items (نام کوتاه عامل) باید متن ۱ تا ۲۴ حرفی باشد.`);
    }
    const keys = items.map((it: { key?: unknown }) => String(it?.key)).sort().join(',');
    if (keys !== [...RATING_KEYS].sort().join(',')) {
      errors.push(`${file}: کلیدهای ratings.items باید دقیقاً ${RATING_KEYS.join('، ')} باشند (هر کدام یک بار).`);
    }
  }
  checkOptions(raw, 'lastOrder.options', LAST_ORDER_IDS, errors, file);
  checkOptions(raw, 'heardFrom.options', HEARD_FROM_IDS, errors, file);
  checkOptions(raw, 'lastPurchase.options', LAST_PURCHASE_IDS, errors, file);
  checkFollowupQuestions(raw, errors, file);
  const channels = (raw as { channels?: unknown }).channels;
  if (!isStringMap(channels) || !('direct' in channels)) {
    errors.push(`${file}: channels باید شامل کانال direct باشد.`);
  } else {
    for (const code of Object.keys(channels)) {
      if (!/^[a-z0-9_]{1,16}$/.test(code)) errors.push(`${file}: کد کانال «${code}» نامعتبر است.`);
    }
  }
  const reps = (raw as { reps?: unknown }).reps;
  if (reps !== undefined && !isStringMap(reps)) errors.push(`${file}: reps باید نگاشت «کد ← نام» باشد.`);
  return errors.length > before ? null : ({ reps: {}, ...(raw as object) } as SurveyConfig);
}

export function validateThemes(raw: unknown, errors: string[], file = 'themes.json'): ThemeDef[] {
  const themes = (raw as { themes?: unknown } | null)?.themes;
  if (!Array.isArray(themes)) {
    errors.push(`${file}: کلید themes باید لیست باشد.`);
    return [];
  }
  const list = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === 'string');
  themes.forEach((t: Partial<ThemeDef>, i: number) => {
    if (typeof t?.id !== 'string' || !/^[a-z0-9_]{1,32}$/.test(t.id)) errors.push(`${file}: شناسه‌ی موضوع شماره‌ی ${i + 1} نامعتبر است.`);
    if (typeof t?.label !== 'string' || !t.label.trim()) errors.push(`${file}: موضوع «${String(t?.id)}» برچسب ندارد.`);
    if (!list(t?.keywords)) errors.push(`${file}: keywords موضوع «${String(t?.id)}» باید لیست متن باشد.`);
    if (t?.exact !== undefined && !list(t.exact)) errors.push(`${file}: exact موضوع «${String(t?.id)}» باید لیست متن باشد.`);
    if (t?.exclude !== undefined && !list(t.exclude)) errors.push(`${file}: exclude موضوع «${String(t?.id)}» باید لیست متن باشد.`);
  });
  return themes as ThemeDef[];
}

export function validateProductStopwords(raw: unknown, errors: string[], file = 'themes.json'): string[] {
  const list = (raw as { productStopwords?: unknown } | null)?.productStopwords;
  if (list === undefined) return [];
  if (!Array.isArray(list) || !list.every((x) => typeof x === 'string')) {
    errors.push(`${file}: productStopwords باید لیست متن باشد.`);
    return [];
  }
  return list as string[];
}

export interface SurveyFiles {
  survey: SurveyConfig;
  themes: ThemeDef[];
  productStopwords: string[];
}

export function loadSurveyFiles(configDir: string): SurveyFiles {
  const errors: string[] = [];
  const survey = validateSurveyConfig(readJson(resolve(configDir, 'survey.fa.json'), errors), errors);
  const themesRaw = readJson(resolve(configDir, 'themes.json'), errors);
  const themes = validateThemes(themesRaw, errors);
  const productStopwords = validateProductStopwords(themesRaw, errors);
  if (errors.length || !survey) throw new ConfigError(`تنظیمات نامعتبر:\n- ${errors.join('\n- ')}`);
  return { survey, themes, productStopwords };
}

function parseInstant(value: string | undefined, name: string, errors: string[]): Date | null {
  if (!value?.trim()) return null;
  const date = new Date(value.trim());
  if (Number.isNaN(date.getTime())) {
    errors.push(`${name} تاریخ معتبری نیست (نمونه: 2026-11-08T08:00:00+03:30).`);
    return null;
  }
  return date;
}

function parseTrustProxy(value: string | undefined): boolean | number | string {
  const v = (value ?? 'true').trim().toLowerCase();
  if (v === 'true' || v === '') return true;
  if (v === 'false') return false;
  if (/^\d+$/.test(v)) return Number(v);
  return value!.trim();
}

/**
 * Loads `.env` from the project root when there is one (D89). Variables already set in the environment win,
 * so on Liara / Docker the platform's values are never overridden by a stray file.
 */
export function loadDotEnv(file = resolve(ROOT_DIR, '.env')): boolean {
  if (!existsSync(file)) return false;
  process.loadEnvFile(file);
  return true;
}

/** Reads process.env (or a given env) and the JSON files. Throws ConfigError listing every problem. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, nowMs = Date.now()): AppConfig {
  const errors: string[] = [];
  const warnings: string[] = [];
  const appEnv: AppEnv = env.NODE_ENV === 'production' ? 'production' : env.NODE_ENV === 'test' ? 'test' : 'development';
  const prod = appEnv === 'production';

  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) errors.push('PORT نامعتبر است.');

  const databasePath = env.DATABASE_PATH?.trim() || (prod ? '/data/nps.db' : resolve(ROOT_DIR, 'data/nps.db'));

  let adminPassword = env.ADMIN_PASSWORD ?? '';
  if (!adminPassword) {
    if (prod) errors.push('ADMIN_PASSWORD تنظیم نشده است.');
    else {
      adminPassword = 'admin';
      warnings.push('ADMIN_PASSWORD تنظیم نشده؛ در حالت توسعه رمز «admin» است.');
    }
  } else if (adminPassword.length < 12) {
    warnings.push('ADMIN_PASSWORD کوتاه است؛ حداقل ۱۲ نویسه پیشنهاد می‌شود.');
  }

  let sessionSecret = env.SESSION_SECRET ?? '';
  if (sessionSecret.length < 32) {
    if (prod) errors.push('SESSION_SECRET باید حداقل ۳۲ نویسه باشد.');
    else {
      sessionSecret = randomBytes(32).toString('hex');
      warnings.push('SESSION_SECRET تنظیم نشده؛ مقدار موقت ساخته شد و با هر ری‌استارت سشن‌ها باطل می‌شوند.');
    }
  }

  let opensAt = parseInstant(env.SURVEY_OPENS_AT, 'SURVEY_OPENS_AT', errors);
  let closesAt = parseInstant(env.SURVEY_CLOSES_AT, 'SURVEY_CLOSES_AT', errors);
  if (!opensAt || !closesAt) {
    if (prod) {
      if (!env.SURVEY_OPENS_AT) errors.push('SURVEY_OPENS_AT تنظیم نشده است.');
      if (!env.SURVEY_CLOSES_AT) errors.push('SURVEY_CLOSES_AT تنظیم نشده است.');
    } else {
      // A campaign that is already running (D87): opened 5 days ago at 08:00 Tehran and closes in 2 days, so the
      // form is open and seed:demo data lands in the past, as it would mid-campaign.
      const day = 24 * 3600_000;
      opensAt ??= new Date(`${tehranDayKey(new Date(nowMs - 5 * day))}T08:00:00+03:30`);
      closesAt ??= new Date(`${tehranDayKey(new Date(nowMs + 2 * day))}T23:59:59+03:30`);
      warnings.push('بازه‌ی نظرسنجی تنظیم نشده؛ در حالت توسعه از ۵ روز پیش تا ۲ روز بعد باز است.');
    }
  }
  if (opensAt && closesAt && opensAt >= closesAt) errors.push('SURVEY_OPENS_AT باید قبل از SURVEY_CLOSES_AT باشد.');

  const publicBaseUrl = (env.PUBLIC_BASE_URL?.trim() || (prod ? '' : `http://localhost:${port}`)).replace(/\/+$/, '');
  if (!publicBaseUrl) errors.push('PUBLIC_BASE_URL تنظیم نشده است.');
  else if (!/^https?:\/\/[^/\s]+(\/[A-Za-z0-9._~-]+)*$/.test(publicBaseUrl)) {
    errors.push('PUBLIC_BASE_URL باید آدرس کامل باشد، مثل https://sharifianshop.com/nazar یا https://nazar.sharifianshop.com');
  }
  // The app's path: BASE_PATH, or else the path of PUBLIC_BASE_URL (https://sharifianshop.com/nazar → /nazar).
  let basePath = env.BASE_PATH?.trim() ?? '';
  if (!basePath && /^https?:\/\/[^/\s]+\//.test(publicBaseUrl)) basePath = new URL(publicBaseUrl).pathname;
  basePath = basePath.replace(/\/+$/, '');
  if (basePath && !/^(\/[A-Za-z0-9._~-]+)+$/.test(basePath)) errors.push('BASE_PATH باید مثل /nazar باشد.');

  const webhookUrl = env.DETRACTOR_WEBHOOK_URL?.trim() || null;
  if (webhookUrl && !/^https?:\/\//.test(webhookUrl)) errors.push('DETRACTOR_WEBHOOK_URL باید با http یا https شروع شود.');

  const rateLimitPerHour = Number(env.RATE_LIMIT_PER_HOUR ?? 10);
  if (!Number.isInteger(rateLimitPerHour) || rateLimitPerHour < 0) errors.push('RATE_LIMIT_PER_HOUR باید عدد صحیح ۰ یا بیشتر باشد.');

  const configDirRaw = env.CONFIG_DIR?.trim() || 'config';
  const configDir = isAbsolute(configDirRaw) ? configDirRaw : resolve(ROOT_DIR, configDirRaw);
  const backupDir = env.BACKUP_DIR?.trim() || resolve(dirname(databasePath === ':memory:' ? resolve(ROOT_DIR, 'data/x') : databasePath), 'backups');

  let files: SurveyFiles | null = null;
  try {
    files = loadSurveyFiles(configDir);
  } catch (err) {
    errors.push((err as Error).message);
  }

  if (errors.length || !files || !opensAt || !closesAt) {
    throw new ConfigError(`پیکربندی نامعتبر است:\n- ${errors.join('\n- ')}`);
  }

  return {
    env: appEnv,
    port,
    host: env.HOST?.trim() || '0.0.0.0',
    databasePath,
    adminPassword,
    sessionSecret,
    opensAt,
    closesAt,
    publicBaseUrl,
    basePath,
    webhookUrl,
    rateLimitPerHour,
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    configDir,
    backupDir,
    survey: files.survey,
    themes: files.themes,
    productStopwords: files.productStopwords,
    warnings,
  };
}

export type SurveyState = 'not_open' | 'open' | 'closed';

export function surveyState(now: Date, config: Pick<AppConfig, 'opensAt' | 'closesAt'>): SurveyState {
  if (now < config.opensAt) return 'not_open';
  if (now > config.closesAt) return 'closed';
  return 'open';
}
