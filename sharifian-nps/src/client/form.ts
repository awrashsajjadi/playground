// Survey form enhancement: a welcome page and 4 question pages (D157), question 2 under the score with a title that
// follows it, 1–5 ratings that a second tap clears, question-8 chips that exclude each other, draft, funnel events
// and a JSON submit.
// Without this script the server-rendered single-page form still works (classic POST).
import { faDigits } from '../core/fa.ts';
import { normalizeMobile } from '../core/mobile.ts';

interface ClientConfig {
  titles: { promoter: string; passive: string; detractor: string };
  fallbackTitle: string;
  progress: string;
  errors: { nps: string; mobile: string; network: string };
  submit: string;
  submitting: string;
  limits: { reason: number; free_comment: number; lapsed_reason: number };
  /** «آخرین خرید» answers that open the «why» box (D167). */
  lapsedIds: string[];
  lastOrder: { id: string; exclusive: boolean; group: string | null }[];
  ratingKeys: string[];
  test: boolean;
}

interface Draft {
  page: number;
  nps: string | null;
  reason: string;
  ratings: Record<string, string | null>;
  lastOrder: string[];
  heardFrom: string | null;
  lastPurchase: string | null;
  lapsedReason: string;
  missingProduct: string;
  freeComment: string;
  contactOk: boolean;
}

/** The path the app runs under, e.g. /nazar (D165); set by the server on <html data-base>. */
const BASE = document.documentElement.getAttribute('data-base') || '';
/** Page 1 is the welcome; the progress counts the 4 question pages after it. */
const PAGES = 5;
const NPS_PAGE = 3;
const DRAFT_KEY = 'sharifian-nps-draft-v3';
/** The page each server-side field error belongs to (mirrors FIELD_PAGE in services/submit.ts). */
const FIELD_PAGE: Record<string, number> = {
  ratings: 2, nps: 3, reason: 3, last_order: 4, heard_from: 4, missing_product: 4, free_comment: 5, mobile: 5,
};

function readDraft(): Draft | null {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY);
    return raw ? (JSON.parse(raw) as Draft) : null;
  } catch {
    return null;
  }
}

function writeDraft(draft: Draft): void {
  try {
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  } catch {
    /* storage may be blocked (private mode) — the form still works */
  }
}

function clearDraft(): void {
  try {
    sessionStorage.removeItem(DRAFT_KEY);
  } catch {
    /* ignore */
  }
}

function init(): void {
  document.documentElement.classList.add('js');
  // Tells the inline fallback timer (security.ts, D59) that the bundle runs; without it the page drops to the no-JS layout after 8 s.
  (window as unknown as { __nps?: boolean }).__nps = true;

  const form = document.getElementById('nps') as HTMLFormElement | null;
  const configEl = document.getElementById('nps-config');
  if (!form || !configEl) return;
  const cfg = JSON.parse(configEl.textContent || '{}') as ClientConfig;

  const $ = <T extends Element>(selector: string) => form.querySelector<T>(selector);
  const all = <T extends Element>(selector: string) => Array.prototype.slice.call(form.querySelectorAll(selector)) as T[];
  const steps = all<HTMLElement>('.step');
  const bar = document.querySelector<HTMLElement>('.progress-bar');
  const pageCount = $<HTMLElement>('#page-count');
  const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement | null;
  const tk = field('tk')?.value ?? '';
  const src = field('src')?.value ?? 'direct';
  const rep = field('rep')?.value ?? '';
  const title2 = $<HTMLElement>('#q2');
  const reasonBlock = $<HTMLElement>('#reason-block');
  const lapsedBlock = $<HTMLElement>('#lapsed-block');
  const lapsed = $<HTMLTextAreaElement>('#lapsed_reason');
  const reason = $<HTMLTextAreaElement>('#reason');
  const missing = $<HTMLInputElement>('#missing_product');
  const free = $<HTMLTextAreaElement>('#free_comment');
  const mobile = $<HTMLInputElement>('#mobile');
  const consent = $<HTMLInputElement>('input[name="contact_ok"]');
  const formError = $<HTMLElement>('#form-error');
  const submitBtn = $<HTMLButtonElement>('[data-submit]');
  const errorOf = (name: string) => $<HTMLElement>(`#${name}-error`);

  let current = 1;
  let busy = false;
  const sent: Record<string, boolean> = {};

  const track = (type: string, extra?: Record<string, unknown>) => {
    if (cfg.test) return;
    if (type !== 'nps_selected') {
      if (sent[type]) return;
      sent[type] = true;
    }
    const body = JSON.stringify({ tk, type, src, ...extra });
    try {
      if (!(navigator.sendBeacon && navigator.sendBeacon(`${BASE}/api/events`, body))) {
        fetch(`${BASE}/api/events`, { method: 'POST', body, keepalive: true, headers: { 'content-type': 'text/plain' } }).catch(
          () => undefined,
        );
      }
    } catch {
      /* analytics must never break the form */
    }
  };

  const radioValue = (name: string) => $<HTMLInputElement>(`input[name="${name}"]:checked`)?.value ?? null;
  const setChecked = (name: string, value: string) => {
    const input = all<HTMLInputElement>(`input[name="${name}"]`).find((el) => el.value === value);
    if (input) input.checked = true;
  };
  const nps = (): number | null => {
    const v = radioValue('nps');
    return v === null ? null : Number(v);
  };
  const lastOrder = () => all<HTMLInputElement>('input[name="last_order"]:checked').map((el) => el.value);

  const save = () => {
    const ratings: Record<string, string | null> = {};
    for (const key of cfg.ratingKeys) ratings[key] = radioValue(key);
    writeDraft({
      page: current,
      nps: radioValue('nps'),
      reason: reason?.value ?? '',
      ratings,
      lastOrder: lastOrder(),
      heardFrom: radioValue('heard_from'),
      lastPurchase: radioValue('last_purchase'),
      lapsedReason: lapsed?.value ?? '',
      missingProduct: missing?.value ?? '',
      freeComment: free?.value ?? '',
      contactOk: !!consent?.checked,
    });
  };

  const show = (el: HTMLElement | null, text?: string) => {
    if (!el) return;
    if (text !== undefined) el.textContent = text;
    el.hidden = false;
  };
  const hide = (el: HTMLElement | null) => {
    if (el) el.hidden = true;
  };

  // Question 2 sits under the score on page 3 and appears once a score is chosen; its title follows the score.
  const updateReason = () => {
    const s = nps();
    if (title2) {
      title2.textContent =
        s === null ? cfg.fallbackTitle : s >= 9 ? cfg.titles.promoter : s >= 7 ? cfg.titles.passive : cfg.titles.detractor;
    }
    if (reasonBlock && s !== null) reasonBlock.classList.add('is-open');
  };

  // «چرا این مدت طولانی از ما خرید نکردی؟!» opens under «آخرین خرید» for six months or more (D167). Its text is
  // kept if the answer changes back; the server ignores it then.
  const updateLapsed = () => {
    const open = cfg.lapsedIds.indexOf(radioValue('last_purchase') ?? '') !== -1;
    if (lapsedBlock) lapsedBlock.classList.toggle('is-open', open);
  };

  const counter = (input: HTMLTextAreaElement | null, max: number) => {
    const out = input ? $<HTMLElement>(`#${input.id}-counter`) : null;
    if (!input || !out) return;
    const len = input.value.length;
    if (len >= max - 200) show(out, `${faDigits(len)} / ${faDigits(max)}`);
    else hide(out);
  };

  const go = (n: number, focus = true) => {
    current = Math.max(1, Math.min(PAGES, n));
    for (const step of steps) step.classList.toggle('is-active', Number(step.getAttribute('data-step')) === current);
    document.documentElement.classList.toggle('on-welcome', current === 1);
    if (bar) bar.style.width = `${((current - 1) / (PAGES - 1)) * 100}%`;
    if (pageCount) {
      pageCount.textContent =
        current === 1 ? '' : cfg.progress.replace('{current}', faDigits(current - 1)).replace('{total}', faDigits(PAGES - 1));
    }
    save();
    if (focus) {
      window.scrollTo(0, 0);
      steps[current - 1]?.focus({ preventScroll: true });
    }
  };

  const next = () => {
    if (current === NPS_PAGE && nps() === null) {
      show(errorOf('nps'), cfg.errors.nps);
      $<HTMLInputElement>('input[name="nps"]')?.focus();
      return;
    }
    if (current === 1) track('started');
    if (current === 2) track('page2_done');
    if (current === 3) track('page3_done');
    if (current === 4) track('page4_done');
    go(current + 1);
  };

  // Restore a draft (sessionStorage) unless the server re-rendered the form with values.
  const draft = readDraft();
  const serverPage = Number(form.getAttribute('data-start-page')) || 1;
  if (draft && nps() === null) {
    if (draft.nps !== null) setChecked('nps', draft.nps);
    if (reason && draft.reason) reason.value = draft.reason;
    for (const key of cfg.ratingKeys) {
      const value = draft.ratings?.[key];
      if (value) setChecked(key, value);
    }
    for (const id of draft.lastOrder || []) setChecked('last_order', id);
    if (draft.heardFrom) setChecked('heard_from', draft.heardFrom);
    if (draft.lastPurchase) setChecked('last_purchase', draft.lastPurchase);
    if (lapsed && draft.lapsedReason) lapsed.value = draft.lapsedReason;
    if (missing && draft.missingProduct) missing.value = draft.missingProduct;
    if (free && draft.freeComment) free.value = draft.freeComment;
    if (consent) consent.checked = !!draft.contactOk;
    go(Math.min(draft.page || 1, draft.nps === null ? NPS_PAGE : PAGES), false);
  } else {
    go(serverPage, false);
  }
  updateReason();
  updateLapsed();
  counter(reason, cfg.limits.reason);
  counter(lapsed, cfg.limits.lapsed_reason);
  counter(free, cfg.limits.free_comment);
  track('view');

  // Ratings and «از کجا با ما آشنا شدید؟»: a second tap on the chosen option clears it (radios cannot do that natively).
  let pressed: { input: HTMLInputElement; was: boolean } | null = null;
  const remember = (event: Event) => {
    const target = event.target as HTMLElement;
    const label = target.closest('label');
    const input = target instanceof HTMLInputElement ? target : (label?.control as HTMLInputElement | null | undefined);
    pressed = input && input.type === 'radio' && input.hasAttribute('data-clearable') ? { input, was: input.checked } : null;
  };
  form.addEventListener('pointerdown', remember, true);
  form.addEventListener('mousedown', remember, true);
  form.addEventListener('touchstart', remember, { capture: true, passive: true });

  form.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    // A tap on a label fires two clicks (label, then input): act on the input's click only.
    if (target instanceof HTMLInputElement && target.type === 'radio') {
      if (pressed && pressed.input === target && pressed.was) {
        target.checked = false;
        target.dispatchEvent(new Event('change', { bubbles: true }));
      }
      pressed = null;
    }
    if (target.closest('[data-next]')) next();
    if (target.closest('[data-prev]')) go(current - 1);
  });

  form.addEventListener('change', (event) => {
    const target = event.target as HTMLInputElement;
    if (target.name === 'last_purchase') updateLapsed();
    if (target.name === 'nps') {
      hide(errorOf('nps'));
      updateReason();
      track('nps_selected', { nps: Number(target.value) });
    }
    // Question 8: an exclusive option stands alone; options of one group exclude each other.
    if (target.name === 'last_order' && target.checked) {
      const me = cfg.lastOrder.find((o) => o.id === target.value);
      for (const other of all<HTMLInputElement>('input[name="last_order"]:checked')) {
        if (other === target) continue;
        const o = cfg.lastOrder.find((x) => x.id === other.value);
        if (me?.exclusive || o?.exclusive || (me?.group && me.group === o?.group)) other.checked = false;
      }
      hide(errorOf('last_order'));
    }
    save();
  });

  form.addEventListener('keydown', (event) => {
    const target = event.target as HTMLInputElement;
    // Keyboard equivalent of the second tap: Delete or Backspace clears a rating or the source answer.
    if ((event.key === 'Delete' || event.key === 'Backspace') && target.type === 'radio' && target.hasAttribute('data-clearable')) {
      event.preventDefault();
      target.checked = false;
      updateLapsed();
      save();
    }
  });

  let saveTimer = 0;
  form.addEventListener('input', (event) => {
    const target = event.target as HTMLElement;
    if (target === reason) counter(reason, cfg.limits.reason);
    if (target === lapsed) counter(lapsed, cfg.limits.lapsed_reason);
    if (target === free) counter(free, cfg.limits.free_comment);
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(save, 300);
  });

  mobile?.addEventListener('blur', () => {
    if (mobile.value.trim() && !normalizeMobile(mobile.value)) {
      mobile.setAttribute('aria-invalid', 'true');
      show(errorOf('mobile'), cfg.errors.mobile);
    }
  });
  mobile?.addEventListener('input', () => {
    if (mobile.getAttribute('aria-invalid') === 'true' && normalizeMobile(mobile.value)) {
      mobile.setAttribute('aria-invalid', 'false');
      hide(errorOf('mobile'));
    }
  });

  if (typeof fetch !== 'function') return; // very old browser: let the classic POST happen

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    // Enter inside a page moves on; only the last page submits.
    if (current < PAGES) {
      next();
      return;
    }
    if (busy) return;
    hide(formError);

    const s = nps();
    if (s === null) {
      go(NPS_PAGE);
      show(errorOf('nps'), cfg.errors.nps);
      return;
    }
    const normalized = normalizeMobile(mobile?.value ?? '');
    if (!normalized) {
      mobile?.setAttribute('aria-invalid', 'true');
      show(errorOf('mobile'), cfg.errors.mobile);
      mobile?.focus();
      return;
    }

    const payload: Record<string, unknown> = {
      tk,
      src,
      rep,
      website: field('website')?.value ?? '',
      nps: s,
      reason: reason?.value ?? '',
      last_order: lastOrder(),
      heard_from: radioValue('heard_from'),
      last_purchase: radioValue('last_purchase'),
      lapsed_reason: lapsed?.value ?? '',
      missing_product: missing?.value ?? '',
      free_comment: free?.value ?? '',
      mobile: normalized,
      contact_ok: !!consent?.checked,
    };
    for (const key of cfg.ratingKeys) {
      const value = radioValue(key);
      payload[key] = value === null ? null : Number(value);
    }

    busy = true;
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = cfg.submitting;
    }
    const done = () => {
      busy = false;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = cfg.submit;
      }
    };
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timeout = window.setTimeout(() => controller?.abort(), 15000);

    fetch(`${BASE}/api/submit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(payload),
      signal: controller?.signal,
    })
      .then((res) =>
        res
          .json()
          .catch(() => ({}))
          .then((body: { error?: string; message?: string; messages?: Record<string, string> }) => {
            window.clearTimeout(timeout);
            if (res.status === 201) {
              clearDraft();
              window.location.replace(`${BASE}/thanks`);
              return;
            }
            if (res.status === 409) {
              clearDraft();
              window.location.replace(`${BASE}/already`);
              return;
            }
            if (res.status === 403 || body.error === 'bad_token') {
              window.location.reload();
              return;
            }
            done();
            if (body.error === 'invalid' && body.messages) {
              let first = PAGES;
              const messages = body.messages;
              // No destructuring in for-of: esbuild cannot lower it for the Safari 13 target.
              for (const name of Object.keys(messages)) {
                show(errorOf(name), messages[name] ?? '');
                first = Math.min(first, FIELD_PAGE[name] ?? PAGES);
                const input = name === 'mobile' ? mobile : name === 'reason' ? reason : name === 'free_comment' ? free : name === 'missing_product' ? missing : name === 'lapsed_reason' ? lapsed : null;
                input?.setAttribute('aria-invalid', 'true');
              }
              if (first < current) go(first);
              return;
            }
            show(formError, body.message || cfg.errors.network);
          }),
      )
      .catch(() => {
        window.clearTimeout(timeout);
        done();
        show(formError, cfg.errors.network);
      });
  });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
