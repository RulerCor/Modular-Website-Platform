import { z } from 'zod';
import type { FastifyReply } from 'fastify';
import type { Tx } from '../core/db.js';
import { access } from '../accounts/session.js';
import {
  apiPrefix,
  authDoc,
  found,
  idParam,
  paginate,
  pagination,
  requireThat,
  search,
  uuid,
  type Api,
  type Context,
} from '../core/shared.js';
import { catalog, actionState, entries, type Catalog } from './snapshot.js';
import { card, detail, matchesProfile, site, textMatches } from './view.js';
import { launchChecks } from './launch-checks.js';

const pub = { tags: ['公开内容'] };
const qry = { ...pagination, q: search };
const postFilters = z.strictObject({
  ...qry,
  categoryId: uuid.optional(),
  seasonId: uuid.optional(),
  targetPageId: uuid.optional(),
  tag: search,
});
const resourceFilters = z.strictObject({
  ...qry,
  category: search,
  tag: search,
  language: search,
  seasonId: uuid.optional(),
  license: search,
  type: z.enum(['file', 'external']).optional(),
  sort: z.enum(['latest', 'title', 'updated']).default('latest'),
});
const teamFilters = resourceFilters.extend({ visibility: z.enum(['team', 'public']).optional() });
function resources(c: Catalog, q: z.infer<typeof teamFilters>) {
  const all = entries(c, 'resource').filter((r) => !q.visibility || r.data.visibility === q.visibility);
  const filtered = all.filter((e) => {
    const d = e.data;
    return (
      textMatches(e, q.q) &&
      (!q.category || d.category === q.category) &&
      (!q.license || d.license === q.license) &&
      (!q.tag || d.tags.includes(q.tag)) &&
      (!q.seasonId || (c.entries.has(q.seasonId) && q.seasonId === d.seasonId)) &&
      (!q.language || d.language === q.language) &&
      (!q.type || d.source?.type === q.type)
    );
  });
  if (q.sort === 'title') filtered.sort((a, b) => a.data.title.localeCompare(b.data.title, 'zh'));
  if (q.sort === 'updated') filtered.sort((a, b) => +b.last_publication - +a.last_publication);
  const result = paginate(filtered, q);
  return {
    ...result,
    items: result.items.map((r) => card(c, r)),
    facets: {
      categories: [...new Set(all.map((e) => e.data.category))].sort(),
      tags: [...new Set(all.flatMap((e) => e.data.tags))].sort(),
      languages: [...new Set(all.map((e) => e.data.language))],
      licenses: [...new Set(all.map((e) => e.data.license))].sort(),
    },
  };
}
/** Old paths only resolve if their document is still in the caller's published catalog. */
export async function publishedAtPath(tx: Tx, c: Catalog, path: string) {
  const record = await tx.one<{ doc_id: string }>('SELECT doc_id FROM paths WHERE path=$1', [path]);
  return record ? c.entries.get(record.doc_id) : undefined;
}

export function publicRoutes(api: Api, ctx: Context) {
  const read = <T>(fn: (c: Catalog) => T) => ctx.db.read(async (tx) => fn(await catalog(tx, ctx, 'public')));
  async function byPath(tx: Tx, path: string, team: boolean) {
    const c = await catalog(tx, ctx, team ? 'team' : 'public'),
      entry = found(await publishedAtPath(tx, c, path));
    requireThat(!team || entry.data.kind === 'resource', 404, 'NOT_FOUND', '资料不存在');
    return { to: entry.path !== path ? entry.path : null, content: detail(c, entry) };
  }
  function resolveResult(result: Awaited<ReturnType<typeof byPath>>, reply: FastifyReply) {
    if (result.to)
      return reply
        .code(301)
        .header('location', `${ctx.config.portalDatabase ? '/work' : ctx.config.webOrigin || ''}${result.to}`)
        .send({ redirect: result.to });
    return result.content;
  }
  if (ctx.config.portalDatabase)
    api.get('/public-index', { schema: { ...pub, summary: '审核后公开的内容目录' } }, async () =>
      read((c) => ({
        items: [...c.entries.values()]
          .filter((e) => e.path)
          .map((e) => ({
            path: e.path,
            title: 'title' in e.data ? e.data.title : '',
            kind: e.data.kind,
            summary: 'summary' in e.data ? e.data.summary : '',
            ...(e.data.kind === 'resource' ? { category: e.data.category, tags: e.data.tags } : {}),
          })),
        frozen: c.control.frozen,
      })),
    );
  // This is an internal workbench projection, not part of the stable API contract.
  api.get('/editor/launch-checks', { schema: { hide: true } }, (req) =>
    access(ctx, req, ['editor'], async (tx) => launchChecks(await catalog(tx, ctx, 'public'))),
  );
  api.get('/site', { schema: { ...pub, summary: '线上站点配置、导航、模块与本季' } }, async () =>
    read((c) => ({ ...site(c), features: ctx.config.features })),
  );
  api.get(
    '/resolve',
    {
      schema: {
        ...pub,
        summary: '按前台规范路径解析页面与旧地址',
        querystring: z.strictObject({
          path: z
            .string()
            .max(150)
            .regex(/^\/[a-z0-9-/]*$/),
        }),
      },
    },
    async (req, reply) => {
      return resolveResult(await ctx.db.read((tx) => byPath(tx, req.query.path, false)), reply);
    },
  );
  api.get(
    '/posts',
    { schema: { ...pub, summary: '公开文章列表，支持分类、赛季、栏目、标签', querystring: postFilters } },
    async (req) =>
      read((c) => {
        const q = req.query;
        const rows = entries(c, 'post').filter(
          (e) =>
            textMatches(e, q.q) &&
            (!q.seasonId || (c.entries.has(q.seasonId) && e.data.seasonId === q.seasonId)) &&
            (!q.categoryId || (c.entries.has(q.categoryId) && e.data.categoryId === q.categoryId)) &&
            (!q.targetPageId || (c.entries.has(q.targetPageId) && q.targetPageId === e.data.targetPageId)) &&
            (!q.tag || e.data.tags.includes(q.tag)),
        );
        const result = paginate(rows, q);
        return { ...result, items: result.items.map((e) => card(c, e)) };
      }),
  );
  if (ctx.config.features.seasons)
    api.get(
      '/seasons',
      { schema: { ...pub, summary: '赛季档案，本季置顶', querystring: z.strictObject(qry) } },
      async (req) =>
        read((c) => {
          const rows = entries(c, 'season')
            .filter((e) => textMatches(e, req.query.q))
            .sort(
              (a, b) =>
                Number(b.id === c.currentSeason) - Number(a.id === c.currentSeason) ||
                (b.data.starts || '').localeCompare(a.data.starts || ''),
            );
          return paginate(
            rows.map((r) => card(c, r)),
            req.query,
          );
        }),
    );
  if (ctx.config.features.members)
    api.get(
      '/members',
      {
        schema: {
          tags: ['成员展示'],
          summary: '仅限已发布且在授权期内的成员公开简介',
          querystring: z.strictObject({
            ...qry,
            group: search,
            skill: search,
            seasonId: uuid.optional(),
            status: z.enum(['active', 'alumni']).optional(),
          }),
        },
      },
      async (req) =>
        read((c) => {
          const q = req.query;
          const profiles = entries(c, 'profile');
          const rows = profiles.filter(
            (e) =>
              textMatches(e, q.q) &&
              matchesProfile(c, e.data, q.seasonId, q.group) &&
              (!q.status || e.data.alumni === (q.status === 'alumni')) &&
              (!q.skill || e.data.skills.includes(q.skill)),
          );
          const result = paginate(rows, q);
          return {
            ...result,
            items: result.items.map((r) => card(c, r)),
            facets: {
              skills: [...new Set(profiles.flatMap((e) => e.data.skills))].sort(),
              groups: [
                ...new Set(
                  profiles.flatMap((e) =>
                    e.data.seasons.filter((s) => c.entries.has(s.seasonId)).map((s) => s.group),
                  ),
                ),
              ].sort(),
            },
          };
        }),
    );
  if (ctx.config.features.resources) {
    api.get(
      '/resources',
      {
        schema: {
          tags: ['资料分享'],
          summary: '分享资料页：分类、标签、语言、赛季、关键词和排序',
          querystring: resourceFilters,
        },
      },
      async (req) => read((c) => resources(c, req.query)),
    );
    api.get(
      '/team/resources',
      {
        schema: {
          tags: ['资料分享'],
          security: authDoc,
          summary: '有效成员账号可查看的全部资料',
          querystring: teamFilters,
        },
      },
      (req) =>
        access(ctx, req, ['member'], async (tx) => resources(await catalog(tx, ctx, 'team'), req.query)),
    );
    api.get(
      '/team/resolve',
      {
        schema: {
          tags: ['资料分享'],
          security: authDoc,
          summary: '通过分享网址或旧址解析内部资料',
          querystring: z.strictObject({
            path: z
              .string()
              .max(150)
              .regex(/^\/resources\/[a-z0-9-]+$/),
          }),
        },
      },
      async (req, reply) =>
        resolveResult(await access(ctx, req, ['member'], (tx) => byPath(tx, req.query.path, true)), reply),
    );
    api.get(
      '/team/resources/:id',
      { schema: { tags: ['资料分享'], security: authDoc, summary: '内部资料详情', params: idParam } },
      (req) =>
        access(ctx, req, ['member'], async (tx) => {
          const c = await catalog(tx, ctx, 'team'),
            e = found(c.entries.get(req.params.id));
          requireThat(e.data.kind === 'resource', 404, 'NOT_FOUND', '资料不存在');
          return detail(c, e);
        }),
    );
  }
  for (const [route, kind] of [
    ['posts', 'post'],
    ['pages', 'page'],
    ['seasons', 'season'],
    ['members', 'profile'],
    ['resources', 'resource'],
  ] as const) {
    if ((route === 'seasons' || route === 'members' || route === 'resources') && !ctx.config.features[route])
      continue;
    api.get(
      `/${route}/:id`,
      { schema: { ...pub, summary: `按稳定 ID 获取 ${route} 详情`, params: idParam } },
      async (req) =>
        read((c) => {
          const row = found(c.entries.get(req.params.id));
          requireThat(row.data.kind === kind, 404, 'NOT_FOUND', '未找到公开内容');
          return detail(c, row);
        }),
    );
  }
  api.get(
    '/search',
    {
      schema: {
        ...pub,
        summary: '跨栏目搜索公开文字',
        querystring: z.strictObject({ ...pagination, q: z.string().trim().min(1).max(100) }),
      },
    },
    async (req) =>
      read((c) => {
        const result = paginate(
          [...c.entries.values()].filter((e) => e.path && textMatches(e, req.query.q)),
          req.query,
        );
        return { ...result, items: result.items.map((e) => card(c, e)) };
      }),
  );
  api.get(
    '/actions/:id/follow',
    { schema: { ...pub, summary: '按服务器时间核对限时入口，开放时跳转', params: idParam } },
    async (req, reply) => {
      const url = await read((c) => {
        const data = found(c.entries.get(req.params.id)).data;
        requireThat(data.kind === 'action', 404, 'NOT_FOUND', '入口不存在');
        requireThat(data.url && actionState(data, c.at) === 'open', 410, 'CLOSED', data.closedText);
        return data.url;
      });
      return reply.redirect(url, 302);
    },
  );
  api.get('/sitemap', { schema: { ...pub, summary: '只含可访问的规范路径，供前端生成站点地图' } }, async () =>
    read((c) => {
      const urls = [...c.entries.values()]
        .filter((e) => e.path)
        .map((e) => ({ path: e.path, updatedAt: e.last_publication }));
      const lists = [
        '/posts',
        ...Object.entries(c.features)
          .filter(([, on]) => on)
          .map(([key]) => `/${key}`),
      ];
      return { urls, collections: lists.filter((path) => !urls.some((u) => u.path === path)) };
    }),
  );
  api.get('/capabilities', { schema: { ...pub, summary: '站点可用能力与客户端限制' } }, async () => ({
    version: 1,
    features: ctx.config.features,
    api: apiPrefix,
    limits: { imageMiB: 10, fileMiB: 32, pageSize: 50, blocksPerPage: 100, menuDepth: 2 },
    formats: ['jpg', 'jpeg', 'png', 'webp', 'pdf', 'zip', 'md', 'txt', 'csv', 'json', 'step', 'stp'],
  }));
}
