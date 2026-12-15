// Demo data for reviewing the dashboard before the campaign: 500 customers + 180 realistic responses (spec §8).
// Every row is marked (customers.is_demo, responses.kind='demo', events 'demo-*') so seed:clear removes
// exactly these rows and nothing real. Deterministic (fixed PRNG seed) so screenshots are reproducible.
import { DAMAGED_ID, LAPSED_IDS, RATING_KEYS, type RatingKey } from '../core/answers.ts';
import { tehranDayKey } from '../core/date.ts';
import { categorize, type Category } from '../core/nps.ts';
import { compileThemes, responseText, tagThemes } from '../core/themes.ts';
import type { AppConfig } from '../config.ts';
import type { DB } from '../db/db.ts';

export const DEMO_CUSTOMERS = 500;
export const DEMO_RESPONSES = 180;
/** Spec §8: about 30% of responses take the quick path (score + mobile only). */
const MINIMAL_SHARE = 0.3;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CITIES: [string, string, number][] = [
  ['تهران', 'تهران', 30], ['مشهد', 'خراسان رضوی', 12], ['اصفهان', 'اصفهان', 10], ['شیراز', 'فارس', 9],
  ['تبریز', 'آذربایجان شرقی', 8], ['کرج', 'البرز', 7], ['اهواز', 'خوزستان', 6], ['قم', 'قم', 5],
  ['رشت', 'گیلان', 5], ['کرمان', 'کرمان', 4], ['یزد', 'یزد', 2], ['ساری', 'مازندران', 2],
];
const TYPES: [string, number][] = [['عطاری', 35], ['سوپرمارکت', 28], ['رستوران', 14], ['پخش‌کننده', 8], ['قنادی', 8], ['کافه', 7]];
const TIERS: [string, number][] = [['A', 15], ['B', 35], ['C', 50]];
const REPS: [string, number][] = [['r01', 22], ['r02', 20], ['r03', 18], ['r04', 16], ['r05', 14], ['r06', 10]];
const CHANNELS: [string, number][] = [['sms', 40], ['wa', 25], ['call', 10], ['bale', 8], ['direct', 7], ['eitaa', 4], ['tg', 3], ['ig', 3]];
const FIRST = ['علی', 'محمد', 'حسین', 'رضا', 'مهدی', 'امیر', 'سعید', 'حمید', 'مجید', 'ناصر', 'جواد', 'حسن', 'عباس', 'مصطفی', 'یوسف', 'مریم', 'زهرا', 'فاطمه', 'سارا', 'نرگس', 'لیلا', 'الهام', 'مینا', 'شهلا'];
const LAST = ['رضایی', 'احمدی', 'محمدی', 'حسینی', 'کریمی', 'موسوی', 'جعفری', 'صادقی', 'رحیمی', 'نوری', 'اکبری', 'قاسمی', 'کاظمی', 'عباسی', 'حیدری', 'طاهری', 'سلیمانی', 'یزدانی', 'فرهادی', 'نظری'];
const SHOP_WORDS = ['ستاره', 'آفتاب', 'نگین', 'صبا', 'پارس', 'البرز', 'نوین', 'گلستان', 'ارغوان', 'سپید', 'مهر', 'آرش'];

/**
 * Ratings follow the score with different strengths, so the importance–performance matrix has a story:
 * consistency moves most with the score and is middling (urgent), ordering barely moves and scores well,
 * price is weak and moves moderately with the score (spec §8 example).
 */
const FACTORS: Record<RatingKey, { base: number; loading: number }> = {
  r_quality: { base: 4.1, loading: 0.55 },
  r_consistency: { base: 3.5, loading: 0.95 },
  r_ordering: { base: 4.0, loading: 0.3 },
  r_sales_team: { base: 3.9, loading: 0.65 },
  r_packaging: { base: 3.0, loading: 0.45 },
};

/** Question 2 answers. */
const REASONS: Record<Category, string[]> = {
  promoter: [
    'کیفیت ادویه‌ها عالیه؛ زعفران و فلفل همیشه تازه و خوش‌رنگ می‌رسه.',
    'کارشناس فروش‌مون خیلی پیگیر و خوش‌برخورده. ممنون از تیم شریفیان.',
    'تنوع محصول خوبه و بیشتر اقلام عطاری رو یکجا پیدا می‌کنیم.',
    'بسته‌بندی تمیز و محکمه و مشتری‌های ما هم راضی‌ان.',
    'سال‌هاست از شریفیان خرید می‌کنیم؛ جنس اصل و قیمت منصفانه.',
    'ارسال سریع و به‌موقع، حتی توی شلوغی‌های آخر سال.',
    'عطر و طعم ادویه‌ها با بقیه‌ی پخش‌کننده‌ها قابل مقایسه نیست.',
    'پاسخگویی تلفنی خوبه و مشکلات سریع حل می‌شه.',
    'كيفيت جنس همیشه یکسانه و مشتری‌ها سراغش رو می‌گیرن.',
    'عالی',
  ],
  passive: [
    'کیفیت خوبه ولی قیمت‌ها نسبت به بازار کمی بالاست.',
    'اگه ارسال به شهرستان سریع‌تر بود حتماً ۱۰ می‌دادم.',
    'بعضی اقلام مثل هل و دارچین گاهی موجود نیست.',
    'سایت گاهی کنده و ثبت سفارش آنلاین سخت می‌شه.',
    'کاش تخفیف حجمی برای خرید عمده بیشتر بود.',
    'کیفیت از یه بار به بار بعد فرق می‌کنه؛ یکدست‌تر باشه بهتره.',
    'شرایط پرداخت می‌تونست انعطاف بیشتری داشته باشه.',
  ],
  detractor: [
    'سفارش آخر سه روز دیر رسید و چند مشتری رو از دست دادم.',
    'قیمت‌ها هر ماه بالا می‌ره و دیگه به‌صرفه نیست.',
    'زردچوبه‌ی این دفعه رنگ و بوی همیشه رو نداشت.',
    'چند بار تماس گرفتم و کسی جواب نداد.',
    'کسری توی بار داشتیم و پیگیری مرجوعی خیلی طول کشید.',
    'کیسه‌ها پاره رسیده بود و نصف جنس ریخته بود.',
    'برای خرید مدت‌دار چک قبول نمی‌کنن؛ برای ما سخته.',
    'ارسال به اهواز همیشه با تأخیره.',
    'فلفل سیاه کهنه بود و مشتری برگردوند.',
    'برخورد کارشناس فروش مناسب نبود.',
  ],
};

/** Question 11 answers. */
const FREE_COMMENTS: Record<Category, string[]> = {
  promoter: [
    'همین‌طور ادامه بدید، ممنون.',
    'لطفاً لیست قیمت رو هر ماه توی واتساپ بفرستید.',
    'اگه امکان خرید اعتباری بیشتر بشه عالی می‌شه.',
    'یه کاتالوگ چاپی برای مغازه‌ها خیلی کمک می‌کنه.',
  ],
  passive: [
    'زمان دقیق رسیدن بار رو اطلاع بدید که برنامه‌ریزی کنیم.',
    'برای عید زودتر موجودی بگیرید، پارسال کم آوردید.',
    'سایت رو ساده‌تر کنید، از موبایل سخت سفارش می‌دم.',
  ],
  detractor: [
    'اگه وضع ارسال درست نشه مجبوریم سراغ پخش‌کننده‌ی دیگه بریم.',
    'کالای معیوب رو بدون معطلی عوض کنید.',
    'یه شماره‌ی مستقیم برای پیگیری سفارش لازمه.',
    'قیمت‌ها رو ثابت نگه دارید یا زودتر اطلاع بدید.',
  ],
};

/** What a demo text says about the last order, so question 8 never contradicts question 2 or 11. */
const IMPLIES: Record<string, 'on_time_ok' | 'bit_late' | 'very_late' | 'damaged_incomplete'> = {
  'ارسال سریع و به‌موقع، حتی توی شلوغی‌های آخر سال.': 'on_time_ok',
  'بسته‌بندی تمیز و محکمه و مشتری‌های ما هم راضی‌ان.': 'on_time_ok',
  'سفارش آخر سه روز دیر رسید و چند مشتری رو از دست دادم.': 'very_late',
  'ارسال به اهواز همیشه با تأخیره.': 'bit_late',
  'اگه وضع ارسال درست نشه مجبوریم سراغ پخش‌کننده‌ی دیگه بریم.': 'bit_late',
  'کسری توی بار داشتیم و پیگیری مرجوعی خیلی طول کشید.': 'damaged_incomplete',
  'کیسه‌ها پاره رسیده بود و نصف جنس ریخته بود.': 'damaged_incomplete',
  'کالای معیوب رو بدون معطلی عوض کنید.': 'damaged_incomplete',
};
const LAST_ORDER_IDS = ['on_time_ok', 'bit_late', 'very_late', 'damaged_incomplete'];

/**
 * Makes an answered question 8 agree with the texts (a skipped one stays skipped: that is realistic).
 * Uses no random draws, so the seed's sequence, and every other answer, is unchanged.
 */
export function coherentLastOrder(lastOrder: string[], texts: (string | null)[]): string[] {
  if (!lastOrder.length) return lastOrder;
  const set = new Set(lastOrder);
  for (const text of texts) {
    const fact = text ? IMPLIES[text] : undefined;
    if (!fact) continue;
    if (fact === 'on_time_ok') {
      set.clear();
      set.add('on_time_ok');
      continue;
    }
    set.delete('on_time_ok');
    if (fact === 'damaged_incomplete') set.add(fact);
    else if (fact === 'very_late') {
      set.delete('bit_late');
      set.add('very_late');
    } else if (!set.has('very_late')) set.add('bit_late');
  }
  return LAST_ORDER_IDS.filter((id) => set.has(id));
}

/** Question 10 answers, with real-world spelling variants (normalised later by the dashboard). */
/** Answers to «چرا این مدت طولانی از ما خرید نکردی؟!» (D167). */
const LAPSED_REASONS = [
  'قیمت‌ها نسبت به پخش‌کننده‌های دیگه بالاتر بود.',
  'یه مدت مغازه رو بسته بودیم و بازسازی داشتیم.',
  'سفارش قبلی دیر رسید، از جای دیگه خرید کردیم.',
  'کارشناس فروش دیگه پیگیر نبود و تماس نگرفت.',
  'جنسی که می‌خواستیم موجود نبود.',
  'شرایط پرداخت برامون سخت شد.',
  'از یه تأمین‌کننده‌ی محلی خرید می‌کنیم که نزدیک‌تره.',
  'هنوز از خرید قبلی جنس داریم.',
];

const PRODUCTS: [string, number][] = [
  ['زعفران نیم‌مثقالی', 14], ['دارچین لوله‌ای', 11], ['هل سبز درشت', 9], ['زیره کرمانی', 7], ['زعفران نیم مثقالی', 4],
  ['فلفل سفید', 6], ['سماق بسته‌ی کوچک', 5], ['زرشک پفکی', 5], ['گل‌محمدی خشک', 4], ['دارچين لوله‌اي', 2],
  ['زنجبیل پودری', 3], ['جوز هندی', 2], ['پاپریکا دودی', 2],
];

const NOTES: Record<string, string[]> = {
  called: ['تماس گرفته شد؛ قرار شد بار بعدی با تخفیف ارسال شود.', 'مشکل ارسال به واحد لجستیک گزارش شد.', 'با مشتری صحبت شد؛ منتظر نمونه‌ی جدید است.'],
  resolved: ['کالای معیوب جایگزین شد و مشتری راضی بود.', 'شرایط پرداخت جدید پیشنهاد شد و پذیرفت.'],
  unreachable: ['دو بار تماس؛ پاسخ نداد.', 'خاموش بود؛ فردا دوباره تماس.'],
};
const STAFF = ['سارا', 'رضا', 'مدیر فروش'];
/** Follow-up call answers (spec §5). */
const TOP_PRODUCTS = ['زعفران', 'فلفل سیاه', 'زردچوبه', 'دارچین', 'هل', 'زیره'];
const ORDER_CHANNELS: [string, number][] = [['wa', 40], ['call', 22], ['visitor', 15], ['bale', 8], ['site', 7], ['tg', 5], ['eitaa', 3]];
const BIGGER_ORDER = [
  'تخفیف پلکانی برای خرید بالای ۲۰ میلیون',
  'ارسال رایگان به شهرستان',
  'چک یک‌ماهه',
  'بسته‌بندی کوچک‌تر برای فروش خرده',
  'سبد ترکیبی ماهانه با قیمت ثابت',
];
const UAS = [
  'Mozilla/5.0 (Linux; Android 12; SM-A325F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (Linux; Android 10; Redmi Note 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/118.0 Mobile Safari/537.36',
];

export function hasRealData(db: DB): boolean {
  const row = db
    .prepare("SELECT (SELECT COUNT(*) FROM responses WHERE kind = 'live') + (SELECT COUNT(*) FROM customers WHERE is_demo = 0) AS n")
    .get() as { n: number };
  return row.n > 0;
}

export function clearDemo(db: DB): { responses: number; customers: number; events: number } {
  return db.transaction(() => ({
    responses: db.prepare("DELETE FROM responses WHERE kind = 'demo'").run().changes,
    customers: db.prepare('DELETE FROM customers WHERE is_demo = 1').run().changes,
    events: db.prepare("DELETE FROM events WHERE session_id LIKE 'demo-%'").run().changes,
  }))();
}

export function seedDemo(
  db: DB,
  config: AppConfig,
  { seed = 1405, now = Date.now() }: { seed?: number; now?: number } = {},
): { customers: number; responses: number; events: number } {
  const rand = mulberry32(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)] as T;
  const weighted = <T>(pairs: readonly (readonly [...unknown[], number])[]): T => {
    const total = pairs.reduce((s, p) => s + (p[p.length - 1] as number), 0);
    let r = rand() * total;
    for (const p of pairs) {
      r -= p[p.length - 1] as number;
      if (r <= 0) return p as unknown as T;
    }
    return pairs[pairs.length - 1] as unknown as T;
  };
  const chance = (p: number) => rand() < p;
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const themes = compileThemes(config.themes);
  const nowIso = new Date(now).toISOString();

  const DAY = 86_400_000;
  const opens = config.opensAt.getTime();
  // Nothing is dated in the future (D87): while the campaign runs, demo data stops at "now"; before it starts
  // (or after it ends) it covers the whole configured window.
  const end = now > opens && now < config.closesAt.getTime() ? now : config.closesAt.getTime();
  // Campaign days in Tehran (first day busiest after the SMS blast, a bump on day 4 after the reminder).
  const days: string[] = [];
  for (let t = opens; t <= end; t += DAY) days.push(tehranDayKey(new Date(t)));
  const dayWeights = days.map((_, i) => [i, [35, 20, 12, 15, 8, 5, 5][i] ?? 4] as const);
  const instant = (): string => {
    const [dayIndex] = weighted<readonly [number, number]>(dayWeights);
    const day = days[dayIndex] ?? days[0]!;
    const hour = weighted<readonly [number, number]>([[9, 6], [10, 10], [11, 12], [12, 10], [13, 6], [14, 5], [15, 5], [16, 6], [17, 9], [18, 10], [19, 9], [20, 7], [21, 5]])[0];
    const minute = Math.floor(rand() * 60);
    let t = new Date(`${day}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+03:30`).getTime();
    // A time later than `end` on the last day moves to the same hour a day earlier (keeps the hour-of-day shape).
    while (t > end && t - DAY >= opens) t -= DAY;
    return new Date(Math.min(Math.max(t, opens), end)).toISOString();
  };

  return db.transaction(() => {
    clearDemo(db);
    const insertCustomer = db.prepare(`INSERT INTO customers (mobile, name, company, city, province, customer_type, value_tier,
      sales_rep, first_purchase_date, imported_at, is_demo) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`);
    const customers: { id: number; mobile: string; name: string; city: string; type: string; tier: string; rep: string }[] = [];
    for (let i = 1; i <= DEMO_CUSTOMERS; i++) {
      const [city, province] = weighted<readonly [string, string, number]>(CITIES);
      const [type] = weighted<readonly [string, number]>(TYPES);
      const [tier] = weighted<readonly [string, number]>(TIERS);
      const [rep] = weighted<readonly [string, number]>(REPS);
      const last = pick(LAST);
      const name = `${pick(FIRST)} ${last}`;
      const company =
        type === 'عطاری' ? `عطاری ${last}` : type === 'پخش‌کننده' ? `پخش ${pick(SHOP_WORDS)}` : `${type} ${pick(SHOP_WORDS)}`;
      const mobile = `09990${String(i).padStart(6, '0')}`;
      const firstPurchase = `${1398 + Math.floor(rand() * 7)}/${String(1 + Math.floor(rand() * 12)).padStart(2, '0')}/${String(1 + Math.floor(rand() * 29)).padStart(2, '0')}`;
      const id = Number(insertCustomer.run(mobile, name, company, city, province, type, tier, rep, firstPurchase, nowIso).lastInsertRowid);
      customers.push({ id, mobile, name, city, type, tier, rep });
    }

    const insertResponse = db.prepare(`INSERT INTO responses (mobile, customer_id, nps, category, reason,
      r_quality, r_consistency, r_ordering, r_sales_team, r_packaging, last_order, heard_from, last_purchase, lapsed_reason, missing_product, free_comment,
      contact_ok, src, rep, duration_ms, ip_hash, user_agent, created_at, followup_status, followup_note, followup_by,
      followup_at, followup_answers, theme_tags, featured, kind)
      VALUES (@mobile, @customer_id, @nps, @category, @reason, @r_quality, @r_consistency, @r_ordering, @r_sales_team, @r_packaging,
      @last_order, @heard_from, @last_purchase, @lapsed_reason, @missing_product, @free_comment, @contact_ok, @src, @rep, @duration_ms, @ip_hash, @user_agent,
      @created_at, @followup_status, @followup_note, @followup_by, @followup_at, @followup_answers, @theme_tags, 0, 'demo')`);
    const insertEvent = db.prepare('INSERT OR IGNORE INTO events (session_id, type, nps, src, created_at) VALUES (?, ?, ?, ?, ?)');

    const pool = [...customers];
    let events = 0;
    for (let i = 0; i < DEMO_RESPONSES; i++) {
      const matched = i < DEMO_RESPONSES - 15;
      const customer = matched ? pool.splice(Math.floor(rand() * pool.length), 1)[0]! : null;
      // Satisfaction shifts by segment so the "why?" sections have something to show.
      let bias = 0;
      if (customer) {
        bias += customer.tier === 'A' ? 0.6 : customer.tier === 'C' ? -0.3 : 0;
        bias += customer.rep === 'r03' ? -0.9 : customer.rep === 'r05' ? 0.5 : 0;
        bias += customer.city === 'اهواز' ? -0.9 : customer.city === 'تهران' ? 0.2 : 0;
        bias += customer.type === 'رستوران' ? -0.3 : 0;
      }
      const pPromoter = clamp(0.47 + 0.12 * bias, 0.1, 0.85);
      const pDetractor = clamp(0.2 - 0.09 * bias, 0.04, 0.7);
      const r = rand();
      const category: Category = r < pPromoter ? 'promoter' : r < pPromoter + pDetractor ? 'detractor' : 'passive';
      const nps =
        category === 'promoter' ? (rand() < 0.6 ? 10 : 9)
        : category === 'passive' ? (rand() < 0.55 ? 8 : 7)
        : weighted<readonly [number, number]>([[0, 3], [1, 2], [2, 5], [3, 10], [4, 15], [5, 30], [6, 35]])[0];
      if (categorize(nps) !== category) throw new Error('demo category mismatch');
      const z = (nps - 7.2) / 2.6; // standardised satisfaction

      const minimal = chance(MINIMAL_SHARE);
      const ratings = Object.fromEntries(RATING_KEYS.map((k) => [k, null])) as Record<RatingKey, number | null>;
      let reason: string | null = null;
      let lastOrder: string[] = [];
      let heardFrom: string | null = null;
      let lastPurchase: string | null = null;
      let lapsedReason: string | null = null;
      let missingProduct: string | null = null;
      let freeComment: string | null = null;
      if (!minimal) {
        if (chance(category === 'detractor' ? 0.75 : category === 'promoter' ? 0.5 : 0.6)) reason = pick(REASONS[category]);
        for (const key of RATING_KEYS) {
          const f = FACTORS[key];
          const value = f.base + f.loading * z * 1.1 + (rand() - 0.5) * 2 * (1.25 - f.loading * 0.6);
          ratings[key] = chance(0.06) ? null : Math.round(clamp(value, 1, 5));
        }
        if (!chance(0.1)) {
          const pProblem = clamp(0.22 - 0.1 * z + (customer?.city === 'اهواز' ? 0.3 : 0), 0.04, 0.85);
          if (chance(pProblem)) {
            // The less satisfied, the worse the delay: «خیلی دیر» comes mostly from unhappy customers.
            const veryLate = clamp(25 - 20 * z, 4, 60);
            const [delay] = weighted<readonly [string | null, number]>([['bit_late', 55], ['very_late', veryLate], [null, 20]]);
            lastOrder = delay ? [delay] : [];
            if (!delay || chance(0.2)) lastOrder.push(DAMAGED_ID);
          } else {
            lastOrder = ['on_time_ok'];
          }
        }
        if (!chance(0.08)) {
          // The less satisfied, the longer since the last order; about half of those explain why.
          lastPurchase = weighted<readonly [string, number]>([
            ['under_1m', clamp(42 + 12 * z, 10, 70)], ['m1_6', 34], ['m6_12', clamp(14 - 6 * z, 4, 30)], ['over_1y', clamp(8 - 5 * z, 2, 25)],
          ])[0];
          if (LAPSED_IDS.includes(lastPurchase) && chance(0.55)) lapsedReason = pick(LAPSED_REASONS);
        }
        if (!chance(0.12)) {
          // Friends bring the happiest customers; Google the least loyal.
          heardFrom = weighted<readonly [string, number]>([
            ['instagram', 34], ['google', 22 - 6 * z], ['friends', 28 + 8 * z], ['other', 14],
          ])[0];
        }
        if (chance(0.28)) {
          missingProduct = chance(0.05)
            ? 'نه'
            : chance(0.2)
              ? `${weighted<readonly [string, number]>(PRODUCTS)[0]}، ${weighted<readonly [string, number]>(PRODUCTS)[0]}`
              : weighted<readonly [string, number]>(PRODUCTS)[0];
        }
        if (chance(0.35)) freeComment = pick(FREE_COMMENTS[category]);
        lastOrder = coherentLastOrder(lastOrder, [reason, freeComment]);
      }
      const contactOk = chance(category === 'detractor' ? 0.6 : category === 'passive' ? 0.3 : 0.08);
      const [src] = weighted<readonly [string, number]>(CHANNELS);
      const createdAt = instant();
      const mobile = customer?.mobile ?? `09991${String(i).padStart(6, '0')}`;

      // Spec §4: a call is due with permission, or for a tier-A detractor (D104). Some are already done.
      let status = contactOk || (category === 'detractor' && customer?.tier === 'A') ? 'todo' : 'none';
      let note: string | null = null;
      let by: string | null = null;
      let at: string | null = null;
      let answers: string | null = null;
      if (status === 'todo') {
        // Every value is drawn whether or not the call happened before `end`, so the random sequence (and every
        // later answer) is the same for a seed taken mid-campaign and one taken after it; only timestamps differ.
        const next = weighted<readonly [string, number]>([['todo', 45], ['called', 25], ['resolved', 18], ['unreachable', 12]])[0];
        const followedUp = Date.parse(createdAt) + (6 + rand() * 40) * 3600_000;
        const noteText = pick(NOTES[next] ?? ['']);
        const staff = pick(STAFF);
        const withAnswers = chance(0.85);
        const shipping: [string, number][] =
          category === 'detractor' ? [['yes', 20], ['partial', 40], ['no', 40]] : [['yes', 55], ['partial', 30], ['no', 15]];
        const call = {
          top_product: pick(TOP_PRODUCTS),
          order_channel: weighted<readonly [string, number]>(ORDER_CHANNELS)[0],
          shipping_info: weighted<readonly [string, number]>(shipping)[0],
          problem_trust: (category === 'detractor' ? 1 : category === 'passive' ? 2 : 3) + Math.floor(rand() * 3),
        };
        const bigger = rand() < 0.6 ? pick(BIGGER_ORDER) : null;
        if (next !== 'todo' && followedUp <= end) {
          status = next;
          note = noteText;
          by = staff;
          at = new Date(followedUp).toISOString();
          if (next !== 'unreachable' && withAnswers) answers = JSON.stringify(bigger ? { ...call, bigger_order: bigger } : call);
        }
      }
      const duration = Math.round(Math.exp(Math.log(minimal ? 26_000 : 58_000) + (rand() - 0.5) * 1.0));
      insertResponse.run({
        mobile,
        customer_id: customer?.id ?? null,
        nps,
        category,
        reason,
        ...ratings,
        last_order: lastOrder.length ? JSON.stringify(lastOrder) : null,
        heard_from: heardFrom,
        last_purchase: lastPurchase,
        lapsed_reason: lapsedReason,
        missing_product: missingProduct,
        free_comment: freeComment,
        contact_ok: contactOk ? 1 : 0,
        src,
        rep: customer && rand() < 0.7 ? customer.rep : null,
        duration_ms: duration,
        ip_hash: Math.floor(rand() * 2 ** 48).toString(16).padStart(12, '0'),
        user_agent: pick(UAS),
        created_at: createdAt,
        followup_status: status,
        followup_note: note,
        followup_by: by,
        followup_at: at,
        followup_answers: answers,
        theme_tags: JSON.stringify(tagThemes(responseText(reason, freeComment, lapsedReason), themes)),
      });
      const sid = `demo-r${i}`;
      for (const type of ['view', 'started', 'page2_done', 'nps_selected', 'page3_done', 'page4_done', 'submitted']) {
        events += insertEvent.run(sid, type, type === 'nps_selected' ? nps : null, src, createdAt).changes;
      }
    }

    // Visitors who left early, so the funnel shows real drop-off (with the score they had chosen, if any).
    const dropouts: [string[], number][] = [
      [['view'], 90],
      [['view', 'started'], 30],
      [['view', 'started', 'page2_done'], 15],
      [['view', 'started', 'page2_done', 'nps_selected'], 25],
      [['view', 'started', 'page2_done', 'nps_selected', 'page3_done'], 15],
      [['view', 'started', 'page2_done', 'nps_selected', 'page3_done', 'page4_done'], 8],
    ];
    let n = 0;
    for (const [types, count] of dropouts) {
      for (let k = 0; k < count; k++) {
        const [src] = weighted<readonly [string, number]>(CHANNELS);
        const at = instant();
        const score = weighted<readonly [number, number]>([[2, 4], [4, 6], [5, 8], [6, 10], [7, 9], [8, 8], [9, 6], [10, 5]])[0];
        for (const type of types) events += insertEvent.run(`demo-d${n}`, type, type === 'nps_selected' ? score : null, src, at).changes;
        n++;
      }
    }

    // A few hand-picked quotes for the printed report.
    db.prepare(`UPDATE responses SET featured = 1 WHERE id IN (
      SELECT id FROM responses WHERE kind = 'demo' AND length(reason) > 40 ORDER BY id LIMIT 4)`).run();
    return { customers: customers.length, responses: DEMO_RESPONSES, events };
  })();
}
