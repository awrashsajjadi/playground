// D165: the app under a path of the WordPress domain, https://sharifianshop.com/nazar. The web server may pass
// URLs with or without the prefix; links, redirects, the cookie path and the browser scripts carry it.
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prefixHtml, prefixPath, stripBasePath } from '../../src/plugins/base-path.ts';
import { MIN_FILL_MS } from '../../src/services/submit.ts';
import { createTestApp, PASSWORD, type TestApp } from '../helpers.ts';

describe('base path helpers', () => {
  it('strips the prefix from incoming URLs, only when it is ours', () => {
    expect(stripBasePath('/nazar', '/nazar')).toBe('/');
    expect(stripBasePath('/nazar/', '/nazar')).toBe('/');
    expect(stripBasePath('/nazar?src=sms', '/nazar')).toBe('/?src=sms');
    expect(stripBasePath('/nazar/admin/login', '/nazar')).toBe('/admin/login');
    expect(stripBasePath('/admin', '/nazar')).toBe('/admin'); // the server already stripped it
    expect(stripBasePath('/nazarx', '/nazar')).toBe('/nazarx');
    expect(stripBasePath('/x', '')).toBe('/x');
  });
  it('prefixes site-absolute paths once, and leaves full URLs alone', () => {
    expect(prefixPath('/admin', '/nazar')).toBe('/nazar/admin');
    expect(prefixPath('/nazar/admin', '/nazar')).toBe('/nazar/admin');
    expect(prefixPath('https://x.ir/a', '/nazar')).toBe('https://x.ir/a');
    expect(prefixPath('//cdn/x', '/nazar')).toBe('//cdn/x');
    expect(prefixHtml('<html lang="fa"><a href="/admin">x</a><form action="/api/submit"><img src="/assets/a.png"><a href="https://x.ir/">', '/nazar'))
      .toBe('<html data-base="/nazar" lang="fa"><a href="/nazar/admin">x</a><form action="/nazar/api/submit"><img src="/nazar/assets/a.png"><a href="https://x.ir/">');
  });
});

describe('the whole app under /nazar (PUBLIC_BASE_URL with a path)', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp({ env: { PUBLIC_BASE_URL: 'https://sharifianshop.com/nazar' } });
  });
  afterEach(async () => {
    await t.app.close();
  });

  it('takes the base path from PUBLIC_BASE_URL', () => {
    expect(t.config.basePath).toBe('/nazar');
  });

  it('serves the form at /nazar with prefixed links, assets and data-base for the scripts', async () => {
    for (const url of ['/nazar', '/nazar/', '/nazar/?src=sms', '/?src=sms']) {
      const res = await t.app.inject({ url });
      expect(res.statusCode, url).toBe(200);
      expect(res.body).toContain('<html data-base="/nazar" lang="fa" dir="rtl">');
      expect(res.body).toContain('action="/nazar/api/submit"');
      expect(res.body).not.toMatch(/(href|src|action)="\/(?!nazar\/|\/)/);
    }
    const css = /href="(\/nazar\/assets\/css\/form\.[0-9a-f]+\.css)"/.exec((await t.app.inject({ url: '/nazar/' })).body)?.[1];
    const sheet = await t.app.inject({ url: css! });
    expect(sheet.statusCode).toBe(200);
    const text = sheet.headers['content-encoding'] === 'gzip' ? gunzipSync(sheet.rawPayload).toString() : sheet.body;
    expect(text).toMatch(/url\('\.\.\/fonts\/Vazirmatn-NL-Regular\.[0-9a-f]+\.woff2'\)/); // relative, works under any path
  });

  it('a no-JavaScript submission at /nazar/api/submit redirects to /nazar/thanks', async () => {
    const tk = /name="tk" value="([^"]+)"/.exec((await t.app.inject({ url: '/nazar/' })).body)![1]!;
    t.advance(MIN_FILL_MS);
    const res = await t.app.inject({
      method: 'POST',
      url: '/nazar/api/submit',
      remoteAddress: '5.160.1.1',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ tk, nps: '9', mobile: '09121234567' }).toString(),
    });
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe('/nazar/thanks');
    expect((await t.app.inject({ url: '/nazar/thanks' })).statusCode).toBe(200);
  });

  it('admin: login redirects and the cookie stay under /nazar; HSTS is left to the main site', async () => {
    const guarded = await t.app.inject({ url: '/nazar/admin/dashboard' });
    expect(guarded.statusCode).toBe(302);
    expect(guarded.headers.location).toBe('/nazar/admin/login?next=%2Fadmin%2Fdashboard');
    const res = await t.app.inject({
      method: 'POST',
      url: '/nazar/admin/login',
      remoteAddress: '5.160.1.2',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ password: PASSWORD, name: 'QA', next: '/admin/dashboard' }).toString(),
    });
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toMatch(/^\/nazar\/admin/);
    expect(String(res.headers['set-cookie'])).toContain('Path=/nazar;');
    const cookie = String(res.headers['set-cookie']).split(';')[0]!;
    const dash = await t.app.inject({ url: '/nazar/admin/dashboard', headers: { cookie } });
    expect(dash.statusCode).toBe(200);
    expect(dash.body).toContain('href="/nazar/admin/report"');
    expect(dash.headers['strict-transport-security']).toBeUndefined();
    expect(dash.headers['x-robots-tag']).toBe('noindex, nofollow');
    const links = await t.app.inject({ url: '/nazar/admin/links', headers: { cookie } });
    expect(links.body).toContain('value="https://sharifianshop.com/nazar/?src=sms"');
  });
});
