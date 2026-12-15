// Public routes: the 5-page form (welcome + 4 question pages), submission API, funnel events and result pages.
import type { FastifyInstance, FastifyReply } from 'fastify';
import { surveyState } from '../config.ts';
import { LAPSED_IDS, RATING_KEYS } from '../core/answers.ts';
import { faFullDateTime } from '../core/date.ts';
import { isPublicIp } from '../core/ip.ts';
import { isValidScore } from '../core/nps.ts';
import type { AppContext } from '../context.ts';
import type { EventType } from '../db/repo.ts';
import {
  cleanRep, FIELD_PAGE, fieldMessages, pickChannel, submitResponse,
  type FieldErrors, type FieldName, type FormValues, type SubmitOutcome,
} from '../services/submit.ts';
import { isValidTestLink, issueFormToken, readFormToken } from '../services/tokens.ts';

interface FormRender {
  src: string;
  rep: string | null;
  test: boolean;
  values?: FormValues;
  errors?: FieldErrors;
  formError?: string;
  status?: number;
}

/** Events the browser may send; `submitted` is written by the server itself. */
const CLIENT_EVENTS: readonly EventType[] = ['view', 'started', 'page2_done', 'nps_selected', 'page3_done', 'page4_done'];

/** Logged once per process when the app cannot see visitors' IPs (D162). */
let unknownIpWarned = false;

export function surveyRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { config } = ctx;
  const survey = config.survey;
  const ui = survey.ui;
  const secret = config.sessionSecret;
  const healthCheck = ctx.db.prepare('SELECT 1');

  const message = (reply: FastifyReply, status: number, data: Record<string, unknown>) =>
    reply.code(status).header('cache-control', 'no-store').view('message', data);

  const notOpenText = () => survey.states.notOpen.replace('{date}', faFullDateTime(config.opensAt));

  const stateMessage = (reply: FastifyReply, state: 'not_open' | 'closed', status = 200) =>
    state === 'not_open'
      ? message(reply, status, { title: ui.states.notOpenTitle, text: notOpenText(), emoji: '⏳' })
      : message(reply, status, { title: ui.states.closedTitle, text: survey.states.closed, shop: true });

  const errorMessage = (reply: FastifyReply, status: number, text = ui.errors.generic) =>
    message(reply, status, { title: ui.states.errorTitle, text, emoji: '😕' });

  // Static parts of the client config (the form's JS reads it from <script type="application/json">).
  const clientBase = {
    titles: survey.reason.titles,
    fallbackTitle: ui.reasonFallbackTitle,
    progress: ui.progress,
    errors: { nps: ui.errors.nps, mobile: survey.mobile.error, network: ui.errors.network },
    submit: survey.mobile.submit,
    submitting: ui.submitting,
    limits: { reason: survey.reason.maxLength, free_comment: survey.freeComment.maxLength, lapsed_reason: survey.lastPurchase.lapsed.maxLength },
    lapsedIds: LAPSED_IDS,
    lastOrder: survey.lastOrder.options.map((o) => ({ id: o.id, exclusive: o.exclusive === true, group: o.group ?? null })),
    ratingKeys: RATING_KEYS,
  };

  const renderForm = (reply: FastifyReply, form: FormRender) => {
    const errors = form.errors ?? {};
    const pages = (Object.keys(errors) as FieldName[]).map((f) => FIELD_PAGE[f]);
    const startPage = pages.length ? Math.min(...pages) : form.formError ? 5 : 1;
    return reply
      .code(form.status ?? 200)
      .header('cache-control', 'no-store')
      .view('form', {
        token: issueFormToken(secret, ctx.now().getTime(), form.test),
        src: form.src,
        rep: form.rep,
        test: form.test,
        values: form.values ?? null,
        errors,
        messages: fieldMessages(survey, errors),
        formError: form.formError ?? '',
        startPage,
        client: { ...clientBase, test: form.test },
      });
  };

  app.get('/', async (req, reply) => {
    const q = req.query as Record<string, unknown>;
    const now = ctx.now();
    const test = req.admin !== null || isValidTestLink(secret, q.t, now.getTime());
    const state = surveyState(now, config);
    if (!test && state !== 'open') return stateMessage(reply, state);
    return renderForm(reply, { src: pickChannel(q.src, survey.channels), rep: cleanRep(q.rep), test });
  });

  app.post('/api/submit', { bodyLimit: 32 * 1024 }, async (req, reply) => {
    const json = String(req.headers['content-type'] ?? '').startsWith('application/json');
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    if (!isPublicIp(req.ip) && !unknownIpWarned) {
      unknownIpWarned = true;
      req.log.warn({ ip: req.ip ?? null }, 'client IP not visible (check TRUST_PROXY): the per-IP submit limit is off (D162)');
    }
    const outcome = submitResponse(ctx, {
      body,
      mode: json ? 'json' : 'form',
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
    if (json) return sendJson(reply, outcome);

    // Classic form POST (no JavaScript): Post/Redirect/Get, or re-render the form with errors.
    const again = (extra: Partial<FormRender>) =>
      renderForm(reply, {
        src: pickChannel(body.src, survey.channels),
        rep: cleanRep(body.rep),
        test: readFormToken(secret, body.tk)?.test ?? false,
        status: 400,
        ...extra,
      });
    switch (outcome.kind) {
      case 'created': return reply.redirect('/thanks', 303);
      case 'duplicate': return reply.redirect('/already', 303);
      case 'not_open':
      case 'closed': return stateMessage(reply, outcome.kind, 403);
      case 'rate_limited':
        reply.header('retry-after', String(outcome.retryAfterSec));
        return errorMessage(reply, 429, ui.errors.rateLimited);
      case 'rejected':
      case 'bad_token': return errorMessage(reply, 400);
      case 'too_fast': return again({ values: outcome.values, formError: ui.errors.tooFast });
      case 'invalid': return again({ values: outcome.values, errors: outcome.errors });
    }
  });

  function sendJson(reply: FastifyReply, outcome: SubmitOutcome) {
    switch (outcome.kind) {
      case 'created': return reply.code(201).send({ ok: true, status: 'created', category: outcome.category });
      case 'duplicate': return reply.code(409).send({ ok: false, error: 'duplicate', message: survey.states.duplicate });
      case 'not_open': return reply.code(403).send({ ok: false, error: 'not_open', message: notOpenText() });
      case 'closed': return reply.code(403).send({ ok: false, error: 'closed', message: survey.states.closed });
      case 'rate_limited':
        return reply.code(429).header('retry-after', String(outcome.retryAfterSec))
          .send({ ok: false, error: 'rate_limited', message: ui.errors.rateLimited });
      case 'rejected': return reply.code(400).send({ ok: false, error: 'rejected', message: ui.errors.generic });
      case 'bad_token': return reply.code(400).send({ ok: false, error: 'bad_token', message: ui.errors.generic });
      case 'too_fast': return reply.code(400).send({ ok: false, error: 'too_fast', message: ui.errors.tooFast });
      case 'invalid': {
        const messages = fieldMessages(survey, outcome.errors);
        const first = (Object.keys(outcome.errors) as FieldName[]).sort((a, b) => FIELD_PAGE[a] - FIELD_PAGE[b])[0];
        return reply.code(400).send({
          ok: false, error: 'invalid', fields: outcome.errors, messages, message: first ? messages[first] : ui.errors.generic,
        });
      }
    }
  }

  // Funnel events from sendBeacon (text/plain JSON). Signed token → no invented sessions; test sessions ignored.
  app.post('/api/events', { bodyLimit: 2048 }, async (req, reply) => {
    let data: unknown = req.body;
    if (typeof data === 'string') {
      try {
        data = JSON.parse(data);
      } catch {
        return reply.code(400).send({ ok: false });
      }
    }
    const d = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    const token = readFormToken(secret, d.tk);
    const type = CLIENT_EVENTS.find((t) => t === d.type);
    if (!token || !type || (type === 'nps_selected' && !isValidScore(d.nps))) return reply.code(400).send({ ok: false });
    if (!token.test) {
      const nps = type === 'nps_selected' ? (d.nps as number) : null;
      ctx.repo.insertEvent(token.sid, type, pickChannel(d.src, survey.channels), ctx.now().toISOString(), nps);
    }
    return reply.code(204).send();
  });

  app.get('/thanks', async (_req, reply) =>
    message(reply, 200, { title: survey.thanks.title, text: survey.thanks.text, shop: true }));

  app.get('/already', async (_req, reply) =>
    message(reply, 200, { title: ui.states.duplicateTitle, text: survey.states.duplicate, emoji: '🙏', shop: true }));

  // Polled every 30 s by Docker's HEALTHCHECK and by the host: log only problems, not each poll (D152).
  app.get('/healthz', { logLevel: 'warn' }, async (_req, reply) => {
    healthCheck.get();
    return reply.header('cache-control', 'no-store').send({ ok: true });
  });

  app.get('/robots.txt', async (_req, reply) => reply.type('text/plain; charset=utf-8').send('User-agent: *\nDisallow: /\n'));

  app.get('/favicon.ico', async (_req, reply) => reply.redirect(ctx.assets.url('img/favicon.svg'), 301));
}
