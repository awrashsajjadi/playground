// Dashboard, printable executive report, the follow-up call page, and the featured-quote star.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { faDateTime } from '../core/date.ts';
import { normalizeFa } from '../core/themes.ts';
import type { AppContext } from '../context.ts';
import { csrfToken, requireAdmin } from '../plugins/auth.ts';
import { loadDashboard } from '../services/dashboard.ts';
import { CALL_STATUSES, describeResponse, NOTE_MAX, saveFollowup } from '../services/followups.ts';
import { makeAdminPage } from './admin.ts';

const isJson = (req: FastifyRequest) => String(req.headers['content-type'] ?? '').startsWith('application/json');

/** Only our own dashboard query string may travel through `back`. */
function cleanBack(value: unknown): string {
  return typeof value === 'string' && /^[\w=&%.+-]*$/.test(value) ? value : '';
}

function backTo(value: unknown, anchor: string): string {
  const qs = cleanBack(value);
  return `/admin/dashboard${qs ? `?${qs}` : ''}#${anchor}`;
}

export function dashboardRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { config, repo } = ctx;
  const guard = requireAdmin(config.sessionSecret);
  const page = makeAdminPage(ctx);

  app.get('/admin/dashboard', { preHandler: guard }, async (req, reply) => {
    const d = loadDashboard(ctx, req.query as Record<string, unknown>);
    return page(req, reply, 'dashboard', { title: 'داشبورد', d, search: normalizeFa });
  });

  app.get('/admin/report', { preHandler: guard }, async (req, reply) => {
    const d = loadDashboard(ctx, req.query as Record<string, unknown>);
    return reply
      .header('cache-control', 'no-store')
      .view('admin/report', { d, csrf: req.admin ? csrfToken(config.sessionSecret, req.admin) : '' });
  });

  const notFound = (req: FastifyRequest, reply: FastifyReply) =>
    isJson(req) ? reply.code(404).send({ ok: false, error: 'not_found' }) : reply.code(404).send('Not found');

  const responseOf = (req: FastifyRequest) => {
    const id = Number((req.params as { id: string }).id);
    return Number.isInteger(id) && id > 0 ? repo.responseById(id) : undefined;
  };

  /** The call page (spec §5): the customer's answers on top, the call form below. */
  const callPage = (
    req: FastifyRequest,
    reply: FastifyReply,
    row: NonNullable<ReturnType<typeof responseOf>>,
    extra: { back: string; values?: Record<string, unknown>; errors?: Record<string, unknown>; status?: number },
  ) => {
    const r = describeResponse(ctx, row);
    // Opening the form usually means a call is being logged, so «تماس گرفته شد» is preselected for open items.
    const defaultStatus = r.status === 'none' || r.status === 'todo' ? 'called' : r.status;
    const values = extra.values ?? { status: defaultStatus, note: r.note ?? '', answers: r.answers };
    reply.code(extra.status ?? 200);
    return page(req, reply, 'followup', {
      title: 'ثبت تماس',
      r,
      values,
      errors: extra.errors ?? {},
      statuses: CALL_STATUSES,
      noteMax: NOTE_MAX,
      back: extra.back,
      backUrl: backTo(extra.back, `fu-${r.id}`),
    });
  };

  app.get('/admin/followups/:id', { preHandler: guard }, async (req, reply) => {
    const row = responseOf(req);
    if (!row) return notFound(req, reply);
    return callPage(req, reply, row, { back: cleanBack((req.query as Record<string, unknown>).back) });
  });

  app.post('/admin/followups/:id', { preHandler: guard }, async (req, reply) => {
    const row = responseOf(req);
    if (!row) return notFound(req, reply);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const json = isJson(req);
    const jsonAnswers = (body.answers && typeof body.answers === 'object' ? body.answers : {}) as Record<string, unknown>;
    const outcome = saveFollowup(ctx, row.id, {
      status: body.status,
      note: body.note,
      get: json ? (id) => jsonAnswers[id] : (id) => body[`a_${id}`],
      mode: json ? 'json' : 'form',
      by: req.admin?.name || 'ادمین',
    });
    if (outcome.kind === 'not_found') return notFound(req, reply);
    if (outcome.kind === 'invalid') {
      if (json) return reply.code(400).send({ ok: false, error: 'invalid', fields: outcome.errors });
      const answers: Record<string, unknown> = {};
      for (const q of config.survey.followup.questions) answers[q.id] = body[`a_${q.id}`];
      return callPage(req, reply, row, {
        back: cleanBack(body.back),
        values: { status: body.status, note: typeof body.note === 'string' ? body.note : '', answers },
        errors: outcome.errors,
        status: 400,
      });
    }
    req.log.info({ id: row.id, status: outcome.status, by: outcome.by }, 'follow-up saved');
    if (json) {
      return reply.send({
        ok: true, status: outcome.status, statusLabel: config.survey.ui.followupStatus[outcome.status],
        note: outcome.note, by: outcome.by, at: faDateTime(outcome.at),
      });
    }
    return reply.redirect(backTo(body.back, `fu-${row.id}`), 303);
  });

  app.post('/admin/responses/:id/featured', { preHandler: guard }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const featured = body.featured === true || body.featured === '1';
    if (!Number.isInteger(id)) return reply.code(400).send({ ok: false, error: 'invalid' });
    if (!repo.setFeatured(id, featured)) return notFound(req, reply);
    if (!isJson(req)) return reply.redirect(backTo(body.back, `q-${id}`), 303);
    return reply.send({ ok: true, featured });
  });
}
