// npm run test:load — autocannon against a real server in a separate process.
//  A) 100 concurrent visitors on the form page for 10 s
//  B) 500 submissions (unique mobiles, valid tokens) over 50 concurrent connections:
//     two in three answer all 12 items, the rest take the quick path (score and mobile only)
// Pass criteria (PROMPT.md §8): p95 < 300 ms and zero errors / non-2xx.
import autocannon from 'autocannon';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PORT = 4280; // not 4190: that one is on the Fetch spec "bad ports" list (sieve)
const BASE = `http://127.0.0.1:${PORT}`;
const P95_LIMIT_MS = 300;
/** The dashboard is not in the spec's load criteria; one second keeps a refresh comfortable (D149). */
const DASHBOARD_P95_LIMIT_MS = 1000;
const root = fileURLToPath(new URL('..', import.meta.url));

const server = spawn(process.execPath, ['scripts/serve-test.ts'], {
  cwd: root,
  env: { ...process.env, PORT: String(PORT), RATE_LIMIT_PER_HOUR: '0', SEED_DEMO: '1' },
  stdio: ['ignore', 'ignore', 'inherit'],
});

async function waitForServer(): Promise<void> {
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${BASE}/healthz`)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('test server did not start');
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? 0;
}

interface Outcome {
  name: string;
  requests: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  rps: number;
  errors: number;
  non2xx: number;
}

async function run(name: string, options: autocannon.Options): Promise<Outcome> {
  const latencies: number[] = [];
  const result = await new Promise<autocannon.Result>((resolve, reject) => {
    const instance = autocannon(options, (err, res) => (err ? reject(err) : resolve(res)));
    instance.on('response', (_client, _status, _bytes, responseTime) => {
      latencies.push(responseTime);
    });
  });
  latencies.sort((a, b) => a - b);
  return {
    name,
    requests: latencies.length,
    p50: Math.round(percentile(latencies, 50)),
    p95: Math.round(percentile(latencies, 95)),
    p99: Math.round(percentile(latencies, 99)),
    max: Math.round(latencies.at(-1) ?? 0),
    rps: Math.round(result.requests.average),
    errors: result.errors + result.timeouts,
    non2xx: result.non2xx,
  };
}

let exitCode = 1;
try {
  await waitForServer();

  const formPage = await run('A) فرم — ۱۰۰ کاربر هم‌زمان، ۱۰ ثانیه', {
    url: `${BASE}/?src=sms`,
    connections: 100,
    duration: 10,
  });

  // Tokens must exist and be older than the 5-second minimum fill time before submitting.
  const TOTAL = 500;
  const tokens: string[] = [];
  for (let i = 0; i < TOTAL; i++) {
    const html = await (await fetch(`${BASE}/?src=sms`)).text();
    const tk = /name="tk" value="([^"]+)"/.exec(html)?.[1];
    if (!tk) throw new Error('no form token');
    tokens.push(tk);
  }
  await new Promise((r) => setTimeout(r, 5300));
  const bodies = tokens.map((tk, i) => {
    const nps = i % 11;
    const quick = i % 3 === 2;
    return JSON.stringify({
      tk,
      nps,
      mobile: `0935${String(i).padStart(7, '0')}`,
      src: 'sms',
      ...(quick
        ? {}
        : {
            reason: 'تست بار: ارسال کمی دیر بود',
            r_quality: 1 + (i % 5),
            r_consistency: 1 + ((i + 1) % 5),
            r_ordering: 1 + ((i + 2) % 5),
            r_sales_team: 1 + ((i + 3) % 5),
            r_packaging: 1 + ((i + 4) % 5),
            last_order: nps <= 6 ? ['bit_late', 'damaged_incomplete'] : ['on_time_ok'],
            heard_from: ['instagram', 'google', 'friends'][i % 3],
            missing_product: 'زعفران نیم‌مثقالی',
            free_comment: 'تست بار',
            contact_ok: nps <= 6,
          }),
    });
  });
  let next = 0;
  const submissions = await run('B) ثبت — ۵۰ اتصال هم‌زمان، ۵۰۰ موبایل یکتا', {
    url: BASE,
    connections: 50,
    amount: TOTAL,
    requests: [
      {
        method: 'POST',
        path: '/api/submit',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        setupRequest: (req) => ({ ...req, body: bodies[next++ % TOTAL] }),
      },
    ],
  });

  // C) Not a spec criterion: managers watching the live dashboard (it refreshes every 60 s) while answers
  // arrive. 10 viewers on demo data plus the 500 answers above; reported, with a looser limit of its own.
  const login = await fetch(`${BASE}/admin/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ password: 'screenshot-password-123', name: 'تست بار' }).toString(),
    redirect: 'manual',
  });
  const cookie = login.headers.get('set-cookie')?.split(';')[0];
  if (!cookie) throw new Error(`admin login failed (${login.status})`);
  const dashboard = await run('C) داشبورد — ۱۰ بیننده‌ی هم‌زمان، ۱۰ ثانیه (۶۸۰ پاسخ)', {
    url: `${BASE}/admin/dashboard`,
    connections: 10,
    duration: 10,
    headers: { cookie },
  });

  const rows = [formPage, submissions, dashboard];
  console.log('\n| سناریو | درخواست | req/s | p50 | p95 | p99 | max | خطا | non-2xx |');
  console.log('|---|---|---|---|---|---|---|---|---|');
  for (const r of rows) {
    console.log(`| ${r.name} | ${r.requests} | ${r.rps} | ${r.p50}ms | ${r.p95}ms | ${r.p99}ms | ${r.max}ms | ${r.errors} | ${r.non2xx} |`);
  }
  const failed = [formPage, submissions].filter((r) => r.p95 >= P95_LIMIT_MS || r.errors > 0 || r.non2xx > 0 || r.requests === 0);
  if (dashboard.p95 >= DASHBOARD_P95_LIMIT_MS || dashboard.errors > 0 || dashboard.non2xx > 0 || dashboard.requests === 0) failed.push(dashboard);
  if (submissions.requests !== TOTAL) failed.push(submissions);
  console.log(
    failed.length
      ? `\nFAILED: ${failed.map((f) => f.name).join(', ')}`
      : `\nPASS: فرم و ثبت p95 < ${P95_LIMIT_MS}ms، داشبورد p95 < ${DASHBOARD_P95_LIMIT_MS}ms، بدون خطا`,
  );
  exitCode = failed.length ? 1 : 0;
} catch (err) {
  console.error(err);
} finally {
  server.kill('SIGTERM');
}
process.exit(exitCode);
