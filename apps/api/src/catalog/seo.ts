import { entries, type Catalog, type Entry } from './snapshot.js';
import { card } from './view.js';

const collections = {
  '/posts': { kind: 'post', zh: '最新动态', en: 'News' },
  '/seasons': { kind: 'season', zh: '赛季档案', en: 'Seasons' },
  '/members': { kind: 'profile', zh: '成员介绍', en: 'Members' },
  '/resources': { kind: 'resource', zh: '资料分享', en: 'Resources' },
} as const;
type Collection = keyof typeof collections;
export function isCollection(path: string): path is Collection {
  return Object.hasOwn(collections, path);
}
export function collectionEnabled(c: Catalog, path: Collection) {
  return path === '/posts' || c.features[path.slice(1) as keyof Catalog['features']];
}
export function populatedCollection(c: Catalog, path: Collection) {
  return (
    !c.control.quarantined && collectionEnabled(c, path) && entries(c, collections[path].kind).length > 0
  );
}

interface Metadata {
  title: string;
  description: string;
  canonical: string;
  siteName?: string;
  type: 'article' | 'website';
  language: 'en' | 'zh-CN';
  image?: { url: string; alt: string };
}
export function metadata(c: Catalog, origin: string, path: string, entry?: Entry): Metadata | undefined {
  if (!entry && !(isCollection(path) && populatedCollection(c, path))) return;
  const site = entries(c, 'site')[0]?.data;
  const content = entry && card(c, entry);
  const language = content?.language ?? site?.locale ?? 'zh-CN';
  const collection = isCollection(path) ? collections[path] : undefined;
  const title = content?.title || (collection && (language === 'en' ? collection.en : collection.zh));
  if (!title) return;
  return {
    title,
    description: content?.summary || (path === '/' || collection ? site?.summary || '' : ''),
    canonical: new URL(path, origin).href,
    siteName: site?.title,
    type: entry?.data.kind === 'post' ? 'article' : 'website',
    language,
    image: content?.cover
      ? { url: new URL(content.cover.url, origin).href, alt: content.cover.alt }
      : undefined,
  };
}

function escapeMarkup(value: string) {
  return value.replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!,
  );
}

export function sitemap(c: Catalog, origin: string) {
  const pages = new Map<string, Date | undefined>();
  for (const e of c.entries.values()) if (e.path) pages.set(e.path, e.last_publication);
  for (const path of Object.keys(collections).filter(isCollection))
    if (!pages.has(path) && populatedCollection(c, path)) pages.set(path, undefined);
  const urls = [...pages.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, updated]) => {
      const loc = escapeMarkup(new URL(path, origin).href);
      return `  <url><loc>${loc}</loc>${updated ? `<lastmod>${updated.toISOString()}</lastmod>` : ''}</url>`;
    });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls,
    '</urlset>',
    '',
  ].join('\n');
}

export function withMetadata(html: string, page: Metadata) {
  const name = (key: string, value: string) => `<meta name="${key}" content="${escapeMarkup(value)}" />`;
  const og = (key: string, value: string) => `<meta property="og:${key}" content="${escapeMarkup(value)}" />`;
  const head = [
    `<link rel="canonical" href="${escapeMarkup(page.canonical)}" />`,
    og('url', page.canonical),
    og('title', page.title),
    og('type', page.type),
    og('locale', page.language === 'en' ? 'en_US' : 'zh_CN'),
    name('twitter:card', page.image ? 'summary_large_image' : 'summary'),
    ...(page.siteName ? [og('site_name', page.siteName)] : []),
    ...(page.description ? [name('description', page.description), og('description', page.description)] : []),
    ...(page.image ? [og('image', page.image.url), og('image:alt', page.image.alt)] : []),
  ];
  const title =
    page.siteName && page.siteName !== page.title ? `${page.title} | ${page.siteName}` : page.title;
  return html
    .replace(/(<html\s+lang=")[^"]*(")/i, `$1${page.language}$2`)
    .replace(/<title>[^<]*<\/title>/i, () => `<title>${escapeMarkup(title)}</title>`)
    .replace(/<\/head>/i, () => `    ${head.join('\n    ')}\n  </head>`);
}
