// Running under a path of another site, e.g. https://sharifianshop.com/nazar beside WordPress (D165).
// Routes stay as they are ("/admin", "/api/submit"): incoming URLs lose the prefix, and on the way out the
// prefix is added to links in HTML, to redirects and to the session cookie's path. The browser scripts read
// it from <html data-base>. With no base path none of this runs.
import type { FastifyInstance } from 'fastify';

export function stripBasePath(url: string, base: string): string {
  if (!base || !url.startsWith(base)) return url;
  const rest = url.slice(base.length);
  if (rest === '') return '/';
  if (rest.startsWith('/')) return rest;
  if (rest.startsWith('?')) return `/${rest}`;
  return url; // "/nazarabc" is not ours to rewrite
}

export function prefixPath(path: string, base: string): string {
  if (!path.startsWith('/') || path.startsWith('//')) return path; // absolute URLs and protocol-relative ones stay
  if (path === base || path.startsWith(`${base}/`) || path.startsWith(`${base}?`)) return path;
  return `${base}${path}`;
}

/** Site-absolute links in our own markup (escaped user text cannot contain `href="`), plus data-base on <html>. */
export function prefixHtml(html: string, base: string): string {
  return html
    .replace(/(\s(?:href|action|src|formaction)=")\/(?!\/)/g, `$1${base}/`)
    .replace(/<html(\s|>)/, `<html data-base="${base}"$1`);
}

export function setupBasePath(app: FastifyInstance, base: string): void {
  app.addHook('onSend', async (_req, reply, payload) => {
    const location = reply.getHeader('location');
    if (typeof location === 'string') reply.header('location', prefixPath(location, base));
    const cookie = reply.getHeader('set-cookie');
    if (cookie !== undefined) {
      const scope = (c: string) => c.replace(/;\s*Path=\/(?=;|$)/i, `; Path=${base}`);
      reply.header('set-cookie', Array.isArray(cookie) ? cookie.map((c) => scope(String(c))) : scope(String(cookie)));
    }
    if (typeof payload === 'string' && String(reply.getHeader('content-type') ?? '').startsWith('text/html')) {
      return prefixHtml(payload, base);
    }
    return payload;
  });
}
