import { readFile } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import type { Settings } from '../core/config.js';
import type { Context } from '../core/shared.js';
import { apiPrefix } from '../core/shared.js';
import { publishedAtPath } from './routes.js';
import { catalog } from './snapshot.js';
import { collectionEnabled, isCollection, metadata, sitemap, withMetadata } from './seo.js';

export async function loadSeoSite(config: Settings, indexPath?: string) {
  if (!indexPath) return;
  if (!config.webOrigin || config.portalDatabase)
    throw new Error('SEO_WEB_INDEX requires WEB_ORIGIN and the standalone web build (no PORTAL_DATABASE)');
  const html = await readFile(indexPath, 'utf8');
  if (
    !/<title>[^<]*<\/title>/i.test(html) ||
    !/<\/head>/i.test(html) ||
    !/<script\b[^>]*\bsrc="\/assets\/[^\"]+\.js"/i.test(html)
  )
    throw new Error('SEO_WEB_INDEX must point at apps/web/dist/index.html from the default Vite build');
  return { origin: config.webOrigin, html };
}

const privateShell = new Set(['/search', '/studio', '/archive', '/accounts', '/auth/complete']);
const hidden = { schema: { hide: true } };
const publicPath = /^\/[a-z0-9/-]*$/;

export function seoRoutes(
  app: FastifyInstance,
  ctx: Context,
  { origin, html }: NonNullable<Awaited<ReturnType<typeof loadSeoSite>>>,
) {
  app.get('/robots.txt', hidden, async (_, reply) => {
    reply.removeHeader('X-Robots-Tag');
    return reply
      .type('text/plain; charset=utf-8')
      .send(
        [
          'User-agent: *',
          'Disallow: /api/',
          `Allow: ${apiPrefix}/media/`,
          'Disallow: /_website/',
          `Sitemap: ${new URL('/sitemap.xml', origin).href}`,
          '',
        ].join('\n'),
      );
  });
  app.get('/sitemap.xml', hidden, async (_, reply) => {
    const xml = await ctx.db.read(async (tx) => sitemap(await catalog(tx, ctx, 'public'), origin));
    reply.removeHeader('X-Robots-Tag');
    return reply.type('application/xml; charset=utf-8').send(xml);
  });
  app.get<{ Params: { '*': string }; Querystring: Record<string, unknown> }>(
    '/_website/*',
    hidden,
    async (req, reply) => {
      // Match the browser router: /posts/article/ and /posts/article are the same page.
      const path = ('/' + req.params['*']).replace(/\/+$/, '') || '/';
      const team = path === '/resources' && Object.hasOwn(req.query, 'team');
      const shell = (status: number) => reply.code(status).type('text/html; charset=utf-8').send(html);
      if (privateShell.has(path) || (team && ctx.config.features.resources)) return shell(200);
      if (!publicPath.test(path) || path.length > 150) return shell(404);
      const view = await ctx.db.read(async (tx) => {
        const c = await catalog(tx, ctx, 'public');
        const entry = await publishedAtPath(tx, c, path);
        if (entry?.path && entry.path !== path) return { redirect: new URL(entry.path, origin).href };
        return {
          page: metadata(c, origin, path, entry),
          fallback: path === '/' || (isCollection(path) && collectionEnabled(c, path)),
        };
      });
      if (view.redirect) return reply.redirect(view.redirect, 301);
      if (!view.page) return shell(view.fallback ? 200 : 404);
      reply.removeHeader('X-Robots-Tag');
      return reply.type('text/html; charset=utf-8').send(withMetadata(html, view.page));
    },
  );
}
