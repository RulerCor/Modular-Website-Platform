import { z } from 'zod';
import { access } from '../accounts/session.js';
import { catalog, usable } from '../catalog/snapshot.js';
import { authDoc, may, paginate, pagination, type Actor, type Api, type Context } from '../core/shared.js';
import type { Tx } from '../core/db.js';
import { draft, references, type Draft } from './model.js';

/** Templates produce normal, editable payloads. Changing a recipe never changes a user's pages. */
function recipes(ctx: Context) {
  const features = ctx.config.features;
  const section = (type: string, heading: string) => ({ type, heading });
  const items: { key: string; label: string; tip: string; data: Draft }[] = [];
  const add = (key: string, label: string, tip: string, input: unknown) =>
    items.push({ key, label, tip, data: draft.parse(input) });
  add('basic', '常设介绍', '可调整段落和图片，标题和网址可稍后填写。', {
    kind: 'page',
    blocks: [section('text', '介绍')],
  });
  add('event', '活动专题', '从本页新建文章会自动归入活动动态。', {
    kind: 'page',
    template: 'event',
    blocks: [section('hero', '活动介绍'), { type: 'posts', mode: 'assigned', heading: '活动动态' }],
  });
  add('collection', '聚合页面', '默认显示最新文章，可按需调整列表范围。', {
    kind: 'page',
    template: 'collection',
    blocks: [section('posts', '最新文章')],
  });
  add('post', '文章', '选择分类后可发布；不填摘要时从首段可见正文生成。', {
    kind: 'post',
    blocks: [{ type: 'text' }],
  });
  if (features.seasons)
    add('season', '赛季档案', '填入起止日期、简介和作品，文章列表只收录本季内容。', {
      kind: 'season',
      blocks: [section('text', '本季回顾'), section('posts', '本季动态')],
    });
  if (features.resources)
    add('resource', '分享资料', '默认仅限内部。选择获准文件或 HTTPS 外链，填写版本、许可和来源。', {
      kind: 'resource',
    });
  if (features.resources)
    add('library', '资料分享页', '可编辑 /resources 的介绍和陈列方式，列表只收录公开资料。', {
      kind: 'page',
      slot: 'resources',
      template: 'collection',
      title: '分享资料',
      blocks: [section('resources', '资料库')],
    });
  if (features.members)
    add('directory', '成员展示页', '可编辑 /members 的导语和列表，不读取内部档案字段。', {
      kind: 'page',
      slot: 'members',
      template: 'collection',
      title: '成员',
      blocks: [section('members', '成员简介')],
    });
  return items;
}

interface Notice {
  type: 'profile' | 'asset' | 'resource' | 'action' | 'reference';
  id: string;
  title: string;
  issue: 'expired' | 'expiring' | 'pending' | 'unavailable' | 'missing';
  expiresAt?: Date;
  field?: string;
}

async function attention(tx: Tx, ctx: Context, actor: Actor, days: number) {
  const now = ctx.now(),
    before = new Date(+now + days * 86400000),
    result: Notice[] = [];
  const publisher = may(actor, 'publisher'),
    archivist = may(actor, 'archivist');
  if (ctx.config.features.members && (publisher || archivist)) {
    const profiles = await tx.query<{ id: string; title: string; expires_at: Date }>(
      `SELECT d.id,r.payload->>'title' title,g.expires_at
      FROM documents d JOIN revisions r ON d.id=r.doc_id AND d.released=r.rev
      JOIN profile_grants g ON g.doc_id=d.id AND g.rev=d.released
      WHERE d.kind='profile' AND d.online AND NOT g.revoked AND g.expires_at<=$1`,
      [before],
    );
    for (const p of profiles)
      result.push({
        type: 'profile',
        id: p.id,
        title: p.title,
        issue: p.expires_at <= now ? 'expired' : 'expiring',
        expiresAt: p.expires_at,
      });
  }
  if (publisher) {
    const assets = await tx.query<{ id: string; filename: string; status: string; expires_at: Date | null }>(
      `SELECT id,filename,status,expires_at FROM assets
      WHERE status='pending' OR (status='approved' AND expires_at<=$1)`,
      [before],
    );
    for (const a of assets)
      result.push({
        type: 'asset',
        id: a.id,
        title: a.filename,
        issue: a.status === 'pending' ? 'pending' : a.expires_at! <= now ? 'expired' : 'expiring',
        expiresAt: a.expires_at ?? undefined,
      });
    const c = await catalog(tx, ctx);
    const rows = await tx.query<{ id: string; data: Draft }>(
      `SELECT d.id,r.payload data FROM documents d JOIN revisions r ON d.id=r.doc_id AND d.released=r.rev WHERE d.online AND NOT d.locked`,
    );
    for (const { id, data } of rows) {
      const title = data.title;
      if (data.kind === 'resource' || data.kind === 'action') {
        if (
          (data.kind === 'resource' && !ctx.config.features.resources) ||
          (data.kind === 'action' && !data.enabled)
        )
          continue;
        const end = data.kind === 'resource' ? data.expiresAt : data.endsAt;
        if (end && new Date(end) <= before)
          result.push({
            type: data.kind,
            id,
            title,
            expiresAt: new Date(end),
            issue: new Date(end) <= now ? 'expired' : 'expiring',
          });
      }
      // Only report live dependencies. Never include an internal roster field or a direct download URL.
      if (!c.entries.has(id) && data.kind !== 'resource') continue;
      const uses = references(data);
      for (const r of uses.refs)
        if (!c.entries.has(r.id))
          result.push({ id, title, type: 'reference', issue: 'missing', field: r.path });
      for (const a of uses.assets)
        if (!usable(c, a.id, a.scope))
          result.push({ id, title, type: 'reference', issue: 'unavailable', field: a.path });
    }
  }
  return result.sort(
    (a, b) => (a.expiresAt?.getTime() ?? 0) - (b.expiresAt?.getTime() ?? 0) || a.id.localeCompare(b.id),
  );
}
const edit = { tags: ['内容工作台'], security: authDoc };
export function deskRoutes(api: Api, ctx: Context) {
  api.get(
    '/editor/templates',
    { schema: { ...edit, summary: '获取适用于本网站的草稿模板，可直接作为建稿输入' } },
    (req) =>
      access(ctx, req, ['editor', 'contributor'], async (_tx, a) => ({
        items: recipes(ctx).filter((item) => may(a, 'editor') || item.data.kind === 'post'),
      })),
  );
  api.get(
    '/editor/attention',
    {
      schema: {
        ...edit,
        summary: '待核、许可到期和失效引用清单；档案员只见成员授权项',
        querystring: z.strictObject({
          ...pagination,
          days: z.coerce.number().int().min(0).max(365).default(30),
          type: z.enum(['profile', 'asset', 'resource', 'action', 'reference']).optional(),
        }),
      },
    },
    (req) =>
      access(ctx, req, ['publisher', 'archivist'], async (tx, actor) => {
        const rows = await attention(tx, ctx, actor, req.query.days);
        return paginate(
          rows.filter((r) => !req.query.type || req.query.type === r.type),
          req.query,
        );
      }),
  );
}
