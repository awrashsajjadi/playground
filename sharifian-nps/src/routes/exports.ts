// CSV exports (UTF-8 + BOM for Persian Excel, spec §5): all responses, non-respondents, the follow-up queue,
// and the answers recorded on follow-up calls.
import type { FastifyInstance, FastifyReply } from 'fastify';
import { toCsv, type CsvValue } from '../core/csv.ts';
import { shamsiDateTimeAscii, shamsiStamp } from '../core/date.ts';
import { answerLabel, parseAnswers } from '../core/followup.ts';
import { CATEGORY_LABELS, KIND_LABELS } from '../core/labels.ts';
import type { AppContext } from '../context.ts';
import type { ResponseRow } from '../db/repo.ts';
import { requireAdmin } from '../plugins/auth.ts';
import { parseList, ratingColumns } from '../services/followups.ts';
import { surveyLink } from './admin.ts';

const OVERDUE_MS = 48 * 3600_000;

export function exportRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { config, repo } = ctx;
  const survey = config.survey;
  const guard = requireAdmin(config.sessionSecret);
  const themeLabels = new Map(config.themes.map((t) => [t.id, t.label]));
  const lastOrderLabels = new Map(survey.lastOrder.options.map((o) => [o.id, o.label]));
  const heardLabels = new Map(survey.heardFrom.options.map((o) => [o.id, o.label]));
  const purchaseLabels = new Map(survey.lastPurchase.options.map((o) => [o.id, o.label]));
  const purchase = (id: string | null) => (id ? (purchaseLabels.get(id) ?? id) : null);
  const ratings = ratingColumns(ctx);
  const channel = (src: string) => survey.channels[src] ?? src;
  const labels = (json: string | null, map: Map<string, string>) => parseList(json).map((id) => map.get(id) ?? id).join('، ');
  const yesNo = (v: number) => (v ? 'بله' : 'خیر');
  const status = (r: ResponseRow) => survey.ui.followupStatus[r.followup_status] ?? r.followup_status;
  const when = (iso: string | null) => (iso ? shamsiDateTimeAscii(iso) : null);

  const send = (reply: FastifyReply, name: string, rows: CsvValue[][]) => {
    const stats = repo.stats();
    const demo = stats.demo + stats.demo_customers > 0 ? 'DEMO-' : '';
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="${demo}sharifian-nps-${name}-${shamsiStamp(ctx.now())}.csv"`)
      .header('cache-control', 'no-store')
      .send(toCsv(rows));
  };

  app.get('/admin/export/responses.csv', { preHandler: guard }, async (_req, reply) => {
    const header = [
      'شناسه', 'تاریخ و ساعت (شمسی، تهران)', 'زمان UTC', 'موبایل', 'امتیاز NPS', 'دسته', 'دلیل امتیاز',
      'آخرین خرید', 'چرا مدتی خرید نکرده',
      ...ratings.map((c) => `نمره: ${c.label}`),
      'سفارش آخر', 'آشنایی از', 'محصول درخواستی', 'حرف آخر', 'موضوع‌های متن',
      'اجازه‌ی تماس', 'کانال', 'کد کارشناس لینک', 'نام', 'شرکت', 'شهر', 'استان', 'نوع مشتری', 'سطح', 'کارشناس فروش',
      'وضعیت پیگیری', 'یادداشت پیگیری', 'پیگیری‌کننده', 'زمان پیگیری', 'مدت تکمیل (ثانیه)', 'نوع داده',
    ];
    const rows = repo.responsesForExport().map((r): CsvValue[] => [
      r.id, shamsiDateTimeAscii(r.created_at), r.created_at, r.mobile, r.nps, CATEGORY_LABELS[r.category], r.reason,
      purchase(r.last_purchase), r.lapsed_reason,
      ...ratings.map((c) => r[c.key]),
      labels(r.last_order, lastOrderLabels), r.heard_from ? (heardLabels.get(r.heard_from) ?? r.heard_from) : null,
      r.missing_product, r.free_comment, labels(r.theme_tags, themeLabels),
      yesNo(r.contact_ok), channel(r.src), r.rep, r.name, r.company, r.city, r.province, r.customer_type, r.value_tier,
      r.sales_rep, status(r), r.followup_note, r.followup_by, when(r.followup_at),
      r.duration_ms === null ? null : Math.round(r.duration_ms / 1000), KIND_LABELS[r.kind],
    ]);
    return send(reply, 'responses', [header, ...rows]);
  });

  app.get('/admin/export/non-respondents.csv', { preHandler: guard }, async (_req, reply) => {
    const header = ['موبایل', 'نام', 'شرکت', 'شهر', 'استان', 'نوع مشتری', 'سطح', 'کارشناس فروش', 'لینک پیامک یادآوری', 'نوع داده'];
    const rows = repo.nonRespondents().map((c): CsvValue[] => [
      c.mobile, c.name, c.company, c.city, c.province, c.customer_type, c.value_tier, c.sales_rep,
      surveyLink(config.publicBaseUrl, 'sms2', c.sales_rep), c.is_demo ? KIND_LABELS.demo : KIND_LABELS.live,
    ]);
    return send(reply, 'non-respondents', [header, ...rows]);
  });

  app.get('/admin/export/followups.csv', { preHandler: guard }, async (_req, reply) => {
    const now = ctx.now().getTime();
    const header = [
      'تاریخ و ساعت پاسخ', 'نام', 'شرکت', 'موبایل', 'امتیاز', 'دسته', 'دلیل امتیاز', 'حرف آخر', 'سفارش آخر',
      'آخرین خرید', 'چرا مدتی خرید نکرده',
      'اجازه‌ی تماس', 'سطح', 'کارشناس فروش', 'وضعیت پیگیری', 'یادداشت', 'پیگیری‌کننده', 'زمان پیگیری',
      'بیش از ۴۸ ساعت بدون پیگیری',
    ];
    const rows = repo.followups().map((r): CsvValue[] => [
      shamsiDateTimeAscii(r.created_at), r.name, r.company, r.mobile, r.nps, CATEGORY_LABELS[r.category], r.reason,
      r.free_comment, labels(r.last_order, lastOrderLabels), purchase(r.last_purchase), r.lapsed_reason, yesNo(r.contact_ok), r.value_tier, r.sales_rep ?? r.rep,
      status(r), r.followup_note, r.followup_by, when(r.followup_at),
      r.followup_status === 'todo' && now - Date.parse(r.created_at) > OVERDUE_MS ? 'بله' : 'خیر',
    ]);
    return send(reply, 'followups', [header, ...rows]);
  });

  app.get('/admin/export/call-answers.csv', { preHandler: guard }, async (_req, reply) => {
    const questions = survey.followup.questions;
    const header = [
      'زمان تماس', 'پیگیری‌کننده', 'نام', 'شرکت', 'موبایل', 'امتیاز', 'سطح', 'کارشناس فروش', 'وضعیت پیگیری',
      ...questions.map((q) => q.label), 'یادداشت',
    ];
    const rows = repo
      .responsesForExport()
      .filter((r) => r.followup_answers || r.followup_at)
      .sort((a, b) => (a.followup_at ?? '').localeCompare(b.followup_at ?? ''))
      .map((r): CsvValue[] => {
        const answers = parseAnswers(r.followup_answers);
        return [
          when(r.followup_at), r.followup_by, r.name, r.company, r.mobile, r.nps, r.value_tier, r.sales_rep ?? r.rep,
          status(r), ...questions.map((q) => answerLabel(q, answers[q.id])), r.followup_note,
        ];
      });
    return send(reply, 'call-answers', [header, ...rows]);
  });
}
