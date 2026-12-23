import { strict as assert } from 'node:assert';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { buildApp } from '../src/app.js';
import { config, cookieOf, start, text } from './helper.js';

const siteOrigin = 'https://example.test';
const index =
  '<!doctype html><html lang="zh-CN"><head><title>Modular Website Platform</title></head><body><div id="root"></div><script type="module" src="/assets/site.js"></script></body></html>';

// Model the standalone proxy: built assets stay static, API/discovery keep their paths,
// and all browser documents use the HTML upstream. Use real HTTP for this boundary.
async function launchProxy(upstream: string) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, upstream);
    if (url.pathname === '/assets/site.js') {
      res.setHeader('content-type', 'text/javascript');
      return res.end('export {};');
    }
    if (url.pathname === '/_website' || url.pathname.startsWith('/_website/')) {
      res.statusCode = 404;
      return res.end();
    }
    if (!(url.pathname.startsWith('/api/') || ['/robots.txt', '/sitemap.xml'].includes(url.pathname)))
      url.pathname = '/_website' + url.pathname;
    const upstreamResponse = await fetch(url, { method: req.method, redirect: 'manual' });
    res.writeHead(upstreamResponse.status, Object.fromEntries(upstreamResponse.headers));
    res.end(Buffer.from(await upstreamResponse.arrayBuffer()));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return {
    get: (path: string, method = 'GET') =>
      fetch(`http://127.0.0.1:${address.port}${path}`, { method, redirect: 'manual' }),
    close: () =>
      new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

test('standalone proxy serves anonymous metadata and discovery from the released catalog', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'website-seo-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const indexPath = join(dir, 'index.html');
  await writeFile(indexPath, index);
  const { app } = await buildApp(
    { ...config(), webOrigin: siteOrigin },
    {
      seoIndexPath: indexPath,
      now: () => new Date('2026-10-05T18:30:00Z'),
    },
  );
  t.after(() => app.close());
  const proxy = await launchProxy(await app.listen({ host: '127.0.0.1', port: 0 }));
  t.after(proxy.close);

  const inject = (method: 'GET' | 'POST' | 'PUT', path: string, payload?: object, headers = {}) =>
    app.inject({ method, url: '/api/v1' + path, payload, headers: { 'x-site-request': '1', ...headers } });
  const login = await inject('POST', '/auth/demo', { as: 'owner' });
  const cookie = cookieOf(login.headers['set-cookie'], 'team_session');
  async function write(method: 'POST' | 'PUT', path: string, payload: object, headers = {}) {
    const response = await inject(method, path, payload, { cookie, ...headers });
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  }
  const create = (data: object) => write('POST', '/editor/documents', data);
  const command = (doc: { id: string; version: number }, action = 'publish') =>
    write('POST', `/editor/documents/${doc.id}/commands`, {
      action,
      expectedVersion: doc.version,
      ...(action === 'withdraw' ? { reason: 'test removal' } : {}),
    });
  const publish = async (data: object) => command(await create(data));

  const initial = await proxy.get('/');
  assert.equal(initial.status, 200);
  assert.equal(initial.headers.get('x-robots-tag'), 'noindex');
  assert.doesNotMatch(await initial.text(), /og:title|canonical/);
  const robots = await proxy.get('/robots.txt');
  assert.match(robots.headers.get('content-type')!, /^text\/plain/);
  assert.match(await robots.text(), /Sitemap: https:\/\/example.test\/sitemap.xml/);
  assert.deepEqual((await app.inject('/')).json().api, '/api/v1');
  assert.equal((await proxy.get('/_website/')).status, 404);

  await publish({ kind: 'site', title: 'Site & Co.', locale: 'en', contact: 'info@example.test' });
  await publish({ kind: 'page', title: 'Released home', slot: 'home', language: 'en', blocks: [text] });
  const category = await publish({ kind: 'category', title: 'Updates' });
  const png = await sharp({ create: { width: 8, height: 6, channels: 3, background: 'blue' } })
    .png()
    .toBuffer();
  const boundary = '----SEOUpload';
  const image = await write(
    'POST',
    '/editor/assets',
    Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="cover.png"\r\nContent-Type: image/png\r\n\r\n`,
      ),
      png,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
    { 'content-type': `multipart/form-data; boundary=${boundary}` },
  );
  await write('PUT', `/editor/assets/${image.id}/permission`, {
    action: 'approve',
    expectedVersion: 1,
    scopes: ['post'],
    alt: 'Test & cover',
    evidence: 'test-license',
    credit: 'Test',
    people: 'none',
    reviewed: true,
    expiresAt: '2027-08-01T00:00:00Z',
  });
  const article = {
    kind: 'post',
    title: 'Article "A" <demo>',
    slug: 'article-old',
    categoryId: category.id,
    byline: 'Test',
    language: 'en',
    summary: 'Released & <quoted> "summary"',
    coverId: image.id,
    blocks: [text],
  };
  const first = await publish(article);
  const live = await command(
    await write('PUT', `/editor/documents/${first.id}`, {
      expectedVersion: first.version,
      data: { ...article, slug: 'article-live' },
    }),
  );
  const pending = await write('PUT', `/editor/documents/${first.id}`, {
    expectedVersion: live.version,
    data: { ...article, title: 'SECRET REVISION', slug: 'secret-revision' },
  });
  await create({ kind: 'page', title: 'Unreleased draft', slug: 'unreleased', blocks: [text] });
  await publish({
    kind: 'resource',
    title: 'Team-only file',
    slug: 'internal',
    visibility: 'team',
    versionLabel: 'v1',
    category: 'Manual',
    license: 'internal',
    credit: 'Test',
    source: { type: 'external', url: 'https://example.test/file' },
  });

  const response = await proxy.get('/posts/article-live?utm_source=proxy');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type')!, /^text\/html/);
  assert.match(response.headers.get('cache-control')!, /no-store/);
  assert.equal(response.headers.get('x-robots-tag'), null);
  const html = await response.text();
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<title>Article &quot;A&quot; &lt;demo&gt; \| Site &amp; Co\.<\/title>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/example\.test\/posts\/article-live"/);
  assert.match(html, /property="og:description" content="Released &amp; &lt;quoted&gt; &quot;summary&quot;"/);
  assert.match(html, /property="og:type" content="article"/);
  assert.match(html, /property="og:image:alt" content="Test &amp; cover"/);
  assert.doesNotMatch(html, /SECRET REVISION|secret-revision|utm_source/);
  const imagePath = new URL(html.match(/property="og:image" content="([^"]+)"/)![1]!).pathname;
  assert.equal((await proxy.get(imagePath)).headers.get('content-type'), 'image/webp');
  const postApi = await proxy.get('/api/v1/resolve?path=/posts/article-live');
  assert.equal((await postApi.json()).title, article.title);
  assert.equal(postApi.headers.get('x-robots-tag'), 'noindex');
  const scriptPath = html.match(/<script[^>]*src="([^"]+)"/)![1]!;
  assert.equal((await proxy.get(scriptPath)).status, 200);
  assert.match(await (await proxy.get('/')).text(), /property="og:title" content="Released home"/);
  assert.match(await (await proxy.get('/posts?limit=10')).text(), /property="og:title" content="News"/);
  const head = await proxy.get('/posts/article-live', 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');

  const trailing = await proxy.get('/posts/article-live/?utm_source=proxy');
  assert.equal(trailing.status, 200);
  assert.equal(trailing.headers.get('x-robots-tag'), null);
  assert.match(await trailing.text(), /rel="canonical" href="https:\/\/example\.test\/posts\/article-live"/);
  for (const path of ['/posts/article-old', '/posts/article-old/']) {
    const alias = await proxy.get(path);
    assert.equal(alias.status, 301);
    assert.equal(alias.headers.get('location'), siteOrigin + '/posts/article-live');
  }
  for (const path of [
    '/accounts',
    '/studio/',
    '/resources?team=1',
    '/search?q=something',
    '/p/unreleased',
    '/resources/internal',
  ]) {
    const unavailable = await proxy.get(path);
    assert.equal(unavailable.status, path.startsWith('/p/') || path === '/resources/internal' ? 404 : 200);
    assert.equal(unavailable.headers.get('x-robots-tag'), 'noindex');
    assert.doesNotMatch(await unavailable.text(), /og:title|canonical|Team-only file|Unreleased draft/);
  }
  const xml = await proxy.get('/sitemap.xml');
  assert.match(xml.headers.get('content-type')!, /^application\/xml/);
  const sitemap = await xml.text();
  assert.match(sitemap, /<loc>https:\/\/example\.test\/<\/loc>/);
  assert.match(sitemap, /<loc>https:\/\/example\.test\/posts<\/loc>/);
  assert.match(sitemap, /\/posts\/article-live<\/loc><lastmod>2026-10-05T18:30:00.000Z<\/lastmod>/);
  assert.doesNotMatch(sitemap, /article-old|unreleased|secret-revision|resources|accounts/);

  await command(pending, 'withdraw');
  for (const path of ['/posts/article-live', '/posts/article-old']) {
    const gone = await proxy.get(path);
    assert.equal(gone.status, 404);
    assert.equal(gone.headers.get('x-robots-tag'), 'noindex');
    assert.doesNotMatch(await gone.text(), /canonical|og:title/);
  }
  assert.doesNotMatch(await (await proxy.get('/sitemap.xml')).text(), /\/posts/);
  assert.equal((await proxy.get(imagePath)).status, 404);
});

test('launch checks are editor-only and work without enabling the HTML proxy', async (t) => {
  const h = await start();
  t.after(h.close);
  assert.equal((await h.app.inject('/sitemap.xml')).statusCode, 404);
  assert.equal((await h.app.inject('/_website/')).statusCode, 404);
  const route = '/editor/launch-checks';
  await h.call('GET', route, undefined, undefined, 401);
  await h.call('GET', route, h.member, undefined, 403);
  const home = { kind: 'page', title: 'Home', slot: 'home', blocks: [text] };
  const draftHome = await h.create(home);
  assert.deepEqual((await h.call('GET', route, h.editor)).items, [
    { code: 'missing-home', severity: 'blocker' },
  ]);
  await h.command(draftHome, 'publish');
  const page = await h.publish({ kind: 'page', title: 'Target', slug: 'target', blocks: [text] });
  const closed = await h.publish({ kind: 'action', title: 'Closed', url: 'https://example.test/join' });
  const target = { type: 'internal', id: page.id };
  const menu = await h.publish({
    kind: 'menu',
    header: [
      { label: 'Hidden', hidden: true, target },
      { label: 'Closed', target: { type: 'action', id: closed.id } },
    ],
    footer: [{ label: 'Footer', children: [{ label: 'Broken Child', target }] }],
  });
  await h.command(page, 'withdraw', h.publisher, { reason: 'test link removal' });
  const category = await h.publish({ kind: 'category', title: 'News' });
  const post = {
    kind: 'post',
    title: 'Live no cover',
    categoryId: category.id,
    byline: 'Editor',
    blocks: [text],
  };
  await h.create({ ...post, title: 'Draft no cover' });
  const live = await h.publish(post);
  assert.deepEqual((await h.call('GET', route, h.editor)).items, [
    {
      code: 'broken-navigation',
      severity: 'warning',
      documentId: menu.id,
      label: 'Broken Child',
      field: 'footer.0.children.0',
    },
    {
      code: 'missing-article-cover',
      severity: 'warning',
      documentId: live.id,
      label: post.title,
      path: live.path,
    },
  ]);
});
