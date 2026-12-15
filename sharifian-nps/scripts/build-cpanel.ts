// npm run build:cpanel — a ready-to-upload package for cPanel's «Setup Node.js App» (CloudLinux Node.js Selector,
// run by Passenger or LiteSpeed). Nothing is built or installed on the host (no npm install, no Vite, no
// TypeScript): the server is compiled to JavaScript, the browser bundles are built and the production
// dependencies are included (D164). Output: dist/sharifian-nps-cpanel.zip with one folder, nps/.
// With --update: dist/sharifian-nps-cpanel-update.zip, the same without settings.env, so extracting it over an
// installed copy keeps the settings (the data folder is never in a package).
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transform } from 'esbuild';
import { buildClient } from './build-client.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIST = join(ROOT, 'dist');
const APP = join(DIST, 'cpanel', 'nps'); // the cPanel «Application root»
const SERVER = join(APP, 'server');
const UPDATE = process.argv.includes('--update');
const ZIP = join(DIST, UPDATE ? 'sharifian-nps-cpanel-update.zip' : 'sharifian-nps-cpanel.zip');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

/** src/**.ts → server/src/**.js with the same layout, so paths built from import.meta.url still point right. */
async function compileServer(): Promise<number> {
  let count = 0;
  for (const file of walk(join(ROOT, 'src'))) {
    const rel = relative(ROOT, file);
    if (rel.startsWith(join('src', 'client'))) continue; // browser code: shipped as public/build bundles
    const out = join(SERVER, rel);
    mkdirSync(dirname(out), { recursive: true });
    if (!file.endsWith('.ts')) {
      cpSync(file, out); // views (.eta) and schema.sql
      continue;
    }
    const { code } = await transform(readFileSync(file, 'utf8'), {
      loader: 'ts',
      format: 'esm',
      target: 'node20',
      platform: 'node',
      legalComments: 'none',
    });
    // Relative imports name .ts files (Node runs TypeScript in development); the compiled files are .js.
    const js = code.replace(/(['"])(\.{1,2}\/[^'"\n]+?)\.ts\1/g, '$1$2.js$1');
    writeFileSync(out.replace(/\.ts$/, '.js'), js);
    count++;
  }
  return count;
}

function startupFile(): string {
  return `'use strict';
// Startup file for cPanel «Setup Node.js App» (CloudLinux; Passenger or LiteSpeed). Both load it with require(),
// so it is CommonJS; the app itself, in ./server, is ES modules (D164). It reads settings.env (or .env) beside
// this file, always runs in production mode, keeps the database in ./data and trusts the one web server in front.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// Node 20.12+ (process.loadEnvFile). On Node 20 the database runs as WebAssembly (D166).
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 20 || (major === 20 && minor < 12)) {
  console.error('Node.js ' + process.versions.node + ' is too old. In «Setup Node.js App» choose Node.js 20.12 or newer.');
  console.error('نسخه‌ی Node.js قدیمی است؛ در «Setup Node.js App» نسخه‌ی ۲۰٫۱۲ یا جدیدتر را انتخاب کنید.');
  process.exit(1);
}
process.chdir(__dirname);
// The built-in SQLite (the fallback on older servers, D163) is still marked experimental in Node 22; its one-line
// warning would only alarm whoever reads stderr.log.
const emitWarning = process.emitWarning;
process.emitWarning = function (warning, ...rest) {
  if (String((warning && warning.message) || warning).includes('SQLite is an experimental feature')) return;
  return emitWarning.call(process, warning, ...rest);
};
for (const name of ['settings.env', '.env']) {
  const file = path.join(__dirname, name);
  if (fs.existsSync(file)) process.loadEnvFile(file);
}
// Never the development mode (its admin password is «admin») on a public server.
process.env.NODE_ENV = 'production';
const dataDir = path.join(__dirname, 'data');
if (!process.env.DATABASE_PATH) process.env.DATABASE_PATH = path.join(dataDir, 'nps.db');
if (!process.env.TRUST_PROXY) process.env.TRUST_PROXY = '1';
// The secret that signs logins and form tokens: made once and kept in ./data unless settings.env sets one.
if (!process.env.SESSION_SECRET) {
  const file = path.join(dataDir, 'session-secret.txt');
  fs.mkdirSync(dataDir, { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  process.env.SESSION_SECRET = fs.readFileSync(file, 'utf8').trim();
}
import('./server/src/server.js').catch((err) => {
  console.error(err);
  process.exit(1);
});
`;
}

function settingsFile(): string {
  const example = readFileSync(join(ROOT, '.env.example'), 'utf8');
  const value = (key: string) => new RegExp(`^${key}=(.*)$`, 'm').exec(example)?.[1] ?? '';
  return `# تنظیمات نظرسنجی شریفیان روی cPanel — فقط همین فایل را پر کنید و ذخیره کنید.
# بعد از هر تغییر، در «Setup Node.js App» دکمه‌ی RESTART را بزنید.

# رمز ورود به پنل ادمین؛ دست‌کم ۱۲ نویسه. فقط به مدیر بدهید.
ADMIN_PASSWORD=

# آدرس کامل نظرسنجی، دقیقاً همان Application URL در cPanel (بدون / در آخر).
# برنامه مسیر /nazar را از همین آدرس می‌فهمد (D165).
PUBLIC_BASE_URL=https://sharifianshop.com/nazar

# بازه‌ی کمپین با ساعت تهران: ۲۴ آذر تا پایان ۱ دی ۱۴۰۵.
SURVEY_OPENS_AT=${value('SURVEY_OPENS_AT')}
SURVEY_CLOSES_AT=${value('SURVEY_CLOSES_AT')}

# سقف تلاش ثبت از یک IP در ساعت (برای روزهای پیامک ۳۰ بماند).
RATE_LIMIT_PER_HOUR=${value('RATE_LIMIT_PER_HOUR') || '30'}

# بقیه خودکار است و لازم نیست اینجا بیاید:
# دیتابیس و بکاپ‌ها در پوشه‌ی data کنار app.js، کلید امضا در data/session-secret.txt، حالت production، TRUST_PROXY=1.
`;
}

async function main(): Promise<void> {
  rmSync(join(DIST, 'cpanel'), { recursive: true, force: true });
  rmSync(ZIP, { force: true });
  mkdirSync(SERVER, { recursive: true });

  await buildClient({ minify: true });
  const compiled = await compileServer();
  cpSync(join(ROOT, 'config'), join(SERVER, 'config'), { recursive: true });
  cpSync(join(ROOT, 'public'), join(SERVER, 'public'), { recursive: true });

  // Production dependencies, installed here from the lock file. They sit in server/node_modules, not in the
  // application root, where CloudLinux keeps its own node_modules link for «Run NPM Install».
  for (const f of ['package.json', 'package-lock.json', '.npmrc']) cpSync(join(ROOT, f), join(SERVER, f));
  execFileSync('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: SERVER, stdio: 'inherit' });
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
    name: string; version: string; dependencies: Record<string, string>;
  };
  writeFileSync(
    join(SERVER, 'package.json'),
    `${JSON.stringify({ name: pkg.name, version: pkg.version, private: true, type: 'module', engines: { node: '>=20.12' }, dependencies: pkg.dependencies }, null, 2)}\n`,
  );
  rmSync(join(SERVER, 'package-lock.json'));
  rmSync(join(SERVER, '.npmrc'));
  // better-sqlite3 ships its C sources and binaries for every platform; a Linux host needs only the Linux ones.
  const sqlite = join(SERVER, 'node_modules', 'better-sqlite3');
  for (const d of ['deps', 'src']) rmSync(join(sqlite, d), { recursive: true, force: true });
  for (const f of readdirSync(join(sqlite, 'prebuilds'))) {
    if (!f.startsWith('linux')) rmSync(join(sqlite, 'prebuilds', f));
  }

  writeFileSync(join(APP, 'app.js'), startupFile());
  writeFileSync(
    join(APP, 'package.json'),
    `${JSON.stringify({ name: 'sharifian-nps-cpanel', version: pkg.version, private: true, main: 'app.js', engines: { node: '>=20.12' } }, null, 2)}\n`,
  );
  writeFileSync(join(APP, 'settings.env'), settingsFile());
  cpSync(join(ROOT, 'DEPLOY-CPANEL.fa.md'), join(APP, 'README-cPanel.fa.md'));

  execFileSync('zip', ['-q', '-r', '-9', ZIP, 'nps', ...(UPDATE ? ['-x', 'nps/settings.env'] : [])], { cwd: join(DIST, 'cpanel') });
  const files = walk(APP).length;
  console.log(`cPanel package: ${compiled} server files compiled, ${files} files in all → ${relative(ROOT, ZIP)} (${(statSync(ZIP).size / 1024 / 1024).toFixed(1)} MB)`);
}

await main();
