import { z } from 'zod';
import { access } from '../accounts/session.js';
import { catalog } from '../catalog/snapshot.js';
import {
  audit,
  authDoc,
  digest,
  expectVersion,
  found,
  idParam,
  may,
  paginate,
  pagination,
  permit,
  reason,
  requireThat,
  search,
  uuid,
  version,
  type Actor,
  type Api,
  type Context,
} from '../core/shared.js';
import type { Tx } from '../core/db.js';
import { draft, enabled, enabledContent, kind, slotPath, acceptsPosts } from './model.js';
import {
  canEdit,
  canRead,
  create,
  document,
  documentsWithOwners,
  latest,
  preparePreview,
  present,
  projection,
  readable,
  release,
  review,
  revision,
  save,
  scopedContributor,
  stateOf,
  takeDown,
  type Document,
} from './workflow.js';

const edit = { tags: ['内容工作台'], security: authDoc };
const decision = z.discriminatedUnion('action', [
  z.strictObject({ action: z.enum(['submit', 'publish', 'discard']), expectedVersion: version }),
  z.strictObject({
    action: z.enum(['return', 'withdraw', 'lock', 'unlock']),
    expectedVersion: version,
    reason,
  }),
  z.strictObject({ action: z.literal('restore'), expectedVersion: version, revision: version }),
]);
const filters = z.strictObject({
  ...pagination,
  q: search,
  kind: kind.optional(),
  seasonId: uuid.optional(),
  categoryId: uuid.optional(),
  state: z.enum(['draft', 'published', 'changed', 'locked', 'withdrawn', 'submitted', 'returned']).optional(),
});
export function editorRoutes(api: Api, ctx: Context) {
  // A collection page has kind 'page'. Its fixed slot determines the module it belongs to.
  const excluded = [
    kind.options.filter((k) => !enabled(k, ctx.config)),
    Object.keys(slotPath).filter((slot) => !enabledContent({ kind: 'page', slot }, ctx.config)),
  ];
  const visible = `FROM ${documentsWithOwners} JOIN revisions r ON r.doc_id=d.id AND r.rev=COALESCE(d.draft,d.released)
    WHERE d.kind <> ALL($1::text[]) AND COALESCE(r.payload->>'slot','') <> ALL($2::text[])`;
  const readScope = `((d.kind='profile' AND $3::boolean) OR (d.kind<>'profile' AND $4::boolean)
    OR (d.kind='post' AND o.owner_id=$5::uuid))`;
  const scopeParams = (a: Actor, profiles: boolean) => [
    ...excluded,
    profiles,
    may(a, 'editor'),
    may(a, 'contributor') ? a.id : null,
  ];
  async function visibleDocument(tx: Tx, id: string) {
    return found(
      await tx.one<Document>(`SELECT ${projection} ${visible} AND d.id=$3`, [...excluded, id]),
      '未找到该内容',
    );
  }
  api.get('/editor/workspace', { schema: { ...edit, summary: '工作台入口与站点状态' } }, (req) =>
    access(ctx, req, ['editor', 'admin', 'archivist', 'contributor'], async (tx, a) => {
      const state = await tx.required(
        'SELECT frozen,quarantined,current_season,season_version FROM site_control',
      );
      const counts =
        may(a, 'editor') || scopedContributor(a)
          ? await tx.query(
              `SELECT d.kind, count(*)::int total,count(*) FILTER (WHERE d.draft IS NOT NULL)::int drafts,
      count(*) FILTER (WHERE d.review='submitted')::int submitted ${visible} AND ${readScope} GROUP BY d.kind`,
              scopeParams(a, may(a, 'editor') && (may(a, 'publisher') || may(a, 'archivist'))),
            )
          : [];
      return {
        roles: a.roles,
        features: ctx.config.features,
        ...state,
        ...(!ctx.config.features.seasons && { current_season: null, season_version: 0 }),
        counts,
      };
    }),
  );
  api.get(
    '/editor/documents',
    { schema: { ...edit, summary: '检索草稿、线上版本与审核队列', querystring: filters } },
    (req) =>
      access(ctx, req, ['editor', 'admin', 'archivist', 'contributor'], async (tx, a) => {
        const q = req.query;
        const docs = await tx.query<Document & { title: string }>(
          `SELECT ${projection},r.payload->>'title' AS title ${visible}
      AND (${readScope} OR $6::boolean)
      AND ($7::text IS NULL OR d.kind=$7) AND ($8::text IS NULL OR r.payload->>'seasonId'=$8)
      AND ($9::text IS NULL OR r.payload->>'categoryId'=$9) ORDER BY d.updated_at DESC,d.id`,
          [
            ...scopeParams(a, may(a, 'publisher') || may(a, 'archivist')),
            may(a, 'admin'),
            q.kind ?? null,
            q.seasonId ?? null,
            q.categoryId ?? null,
          ],
        );
        const rows = docs.filter(
          (d) =>
            (!q.q || `${d.title} ${d.path || ''}`.toLowerCase().includes(q.q.toLowerCase())) &&
            (!q.state || q.state === stateOf(d) || q.state === d.review),
        );
        return paginate(
          rows.map((d) =>
            readable(a, d)
              ? present(d)
              : { id: d.id, kind: d.kind, path: d.path, state: stateOf(d), version: d.version },
          ),
          q,
        );
      }),
  );
  api.post(
    '/editor/documents',
    { schema: { ...edit, summary: '创建独立草稿；公开成员简介从档案创建', body: draft } },
    (req) => access(ctx, req, ['editor', 'contributor'], (tx, a) => create(tx, ctx, a, req.body)),
  );
  api.get(
    '/editor/documents/:id',
    { schema: { ...edit, summary: '读取工作稿与线上修订指针', params: idParam } },
    (req) =>
      access(ctx, req, ['editor', 'archivist', 'contributor'], async (tx, a) => {
        const d = await visibleDocument(tx, req.params.id);
        canRead(a, d);
        return {
          ...present(d),
          data: await latest(tx, d),
          liveData: d.online ? await revision(tx, d.id, d.released!) : null,
          aliases: (
            await tx.query<{ path: string }>('SELECT path FROM paths WHERE doc_id=$1 AND path<>$2', [
              d.id,
              d.path,
            ])
          ).map((x) => x.path),
        };
      }),
  );
  api.put(
    '/editor/documents/:id',
    {
      schema: {
        ...edit,
        summary: '自动保存或手动保存完整草稿，要求乐观版本号',
        params: idParam,
        body: z.strictObject({ expectedVersion: version, data: draft }),
      },
    },
    (req) =>
      access(ctx, req, ['editor', 'archivist', 'contributor'], async (tx, a) => {
        const d = await visibleDocument(tx, req.params.id);
        return save(tx, ctx, a, d, req.body.data, req.body.expectedVersion);
      }),
  );
  api.post(
    '/editor/documents/:id/copy',
    { schema: { ...edit, summary: '复制为新草稿，清除网址及发布位置', params: idParam } },
    (req) =>
      access(ctx, req, ['editor'], async (tx, a) => {
        const doc = await visibleDocument(tx, req.params.id),
          d = await latest(tx, doc);
        requireThat(
          d.kind === 'post' || d.kind === 'page' || d.kind === 'resource',
          422,
          'NOT_COPYABLE',
          '仅支持复制页面、文章和资料',
        );
        d.slug = undefined;
        d.title = `${d.title.slice(0, 145)}（副本）`;
        if (d.kind === 'page') d.slot = 'custom';
        if (d.kind === 'post') d.targetPageId = undefined;
        if (d.kind === 'resource') d.visibility = 'team';
        return create(tx, ctx, a, d);
      }),
  );
  api.post(
    '/editor/documents/:id/posts',
    {
      schema: {
        ...edit,
        summary: '在此页面写文章',
        params: idParam,
        body: z.strictObject({
          title: z.string().max(160).default(''),
          categoryId: uuid.optional(),
          seasonId: uuid.optional(),
        }),
      },
    },
    (req) =>
      access(ctx, req, ['editor', 'contributor'], async (tx, a) => {
        const page = found((await catalog(tx, ctx)).entries.get(req.params.id));
        requireThat(acceptsPosts(page.data), 422, 'NO_POSTS_SLOT', '目标页面没有接收文章的列表');
        return create(
          tx,
          ctx,
          a,
          draft.parse({ kind: 'post', targetPageId: page.id, blocks: [{ type: 'rich-text' }], ...req.body }),
        );
      }),
  );
  api.get(
    '/editor/documents/:id/history',
    { schema: { ...edit, summary: '版本时间线', params: idParam, querystring: z.strictObject(pagination) } },
    (req) =>
      access(ctx, req, ['editor', 'archivist', 'contributor'], async (tx, a) => {
        canRead(a, await visibleDocument(tx, req.params.id));
        const { page, limit } = req.query;
        return {
          page,
          limit,
          items: await tx.query(
            `SELECT rev,author_id,saved_at,released_at,payload->>'title' title FROM revisions
        WHERE doc_id=$1 ORDER BY rev DESC LIMIT $2 OFFSET $3`,
            [req.params.id, limit, (page - 1) * limit],
          ),
        };
      }),
  );
  api.get(
    '/editor/documents/:id/history/:rev',
    {
      schema: {
        ...edit,
        summary: '查看单次历史修改',
        params: z.strictObject({ id: uuid, rev: z.coerce.number().int().positive() }),
      },
    },
    (req) =>
      access(ctx, req, ['editor', 'archivist', 'contributor'], async (tx, a) => {
        canRead(a, await visibleDocument(tx, req.params.id));
        return revision(tx, req.params.id, req.params.rev);
      }),
  );
  api.get(
    '/editor/documents/:id/preview',
    {
      schema: {
        ...edit,
        summary: '渲染草稿、改动、关联影响和发布前错误',
        params: idParam,
        querystring: z.strictObject({
          revision: z.coerce.number().int().positive().optional(),
          asCurrent: z.enum(['true', 'false']).optional(),
        }),
      },
    },
    (req) =>
      access(ctx, req, ['editor', 'archivist', 'contributor'], async (tx, a) => {
        const d = await visibleDocument(tx, req.params.id);
        return preparePreview(tx, ctx, a, d, req.query.revision, req.query.asCurrent === 'true');
      }),
  );
  api.post(
    '/editor/documents/:id/commands',
    {
      schema: {
        ...edit,
        summary: '提交、退回、发布、撤回、恢复、放弃修改与应急禁发',
        params: idParam,
        body: decision,
        description: '可设置 Idempotency-Key。重试返回当时结果，replayed=true 不代表当前线上状态。',
      },
    },
    (req) =>
      access(ctx, req, ['editor', 'admin', 'archivist', 'contributor'], async (tx, a) => {
        const { id } = req.params,
          body = req.body,
          key = req.headers['idempotency-key'];
        let scopedDoc: Document | undefined;
        // A cached command result is not an authorization grant after a role change.
        if (scopedContributor(a)) {
          if (body.action === 'lock' || body.action === 'unlock') permit(a, 'admin');
          else if (body.action === 'submit' || body.action === 'discard') {
            scopedDoc = await visibleDocument(tx, id);
            canEdit(a, scopedDoc.kind, scopedDoc);
            if (body.action === 'discard' && scopedDoc.kind === 'post') permit(a, 'editor');
          } else permit(a, 'publisher');
        }
        const fingerprint = digest(JSON.stringify([id, body]));
        if (key !== undefined) {
          requireThat(
            typeof key === 'string' && key.length >= 1 && key.length <= 100,
            400,
            'BAD_KEY',
            '幂等键长度应在 1-100 之间',
          );
          const past = await tx.one<{ fingerprint: string; result: object }>(
            'SELECT fingerprint,result FROM commands WHERE actor=$1 AND key=$2',
            [a.id, key],
          );
          if (past) {
            requireThat(past.fingerprint === fingerprint, 409, 'KEY_REUSED', '请为不同操作使用不同的幂等键');
            return { ...past.result, replayed: true };
          }
        }
        // Emergency removal must remain possible even while a module is switched off.
        const d =
          scopedDoc ??
          (body.action === 'lock' || body.action === 'withdraw'
            ? await document(tx, id)
            : await visibleDocument(tx, id));
        expectVersion(d.version, body.expectedVersion);
        switch (body.action) {
          case 'publish':
            await release(tx, ctx, a, d);
            break;
          case 'lock':
          case 'withdraw':
            await takeDown(tx, ctx, a, d, body.action === 'lock', body.reason);
            break;
          case 'restore': {
            permit(a, 'publisher');
            const data = await revision(tx, id, body.revision);
            await save(tx, ctx, a, d, data, body.expectedVersion, body.revision);
            break;
          }
          default:
            await review(tx, ctx, a, d, body.action, 'reason' in body ? body.reason : undefined);
        }
        const row = await document(tx, id);
        const result = {
          id,
          action: body.action,
          version: row.version,
          state: stateOf(row),
          draft: row.draft,
          released: row.released,
          path: row.path,
          review: row.review,
        };
        if (key)
          await tx.query(
            'INSERT INTO commands(actor,key,fingerprint,result,created_at) VALUES($1,$2,$3,$4,$5)',
            [a.id, key, fingerprint, JSON.stringify(result), ctx.now()],
          );
        return { ...result, replayed: false };
      }),
  );
  if (ctx.config.features.seasons)
    api.put(
      '/editor/current-season',
      {
        schema: {
          ...edit,
          summary: '切换本季，传 null 表示没有本季',
          body: z.strictObject({
            expectedVersion: z.number().int().nonnegative(),
            seasonId: uuid.nullable(),
          }),
        },
      },
      (req) =>
        access(ctx, req, ['publisher'], async (tx, a) => {
          const c = await catalog(tx, ctx);
          const { expectedVersion, seasonId } = req.body;
          expectVersion(c.control.season_version, expectedVersion);
          requireThat(!c.control.frozen || !seasonId, 409, 'FROZEN', '已暂停发布');
          if (seasonId)
            requireThat(
              c.entries.get(seasonId)?.data.kind === 'season',
              422,
              'BAD_SEASON',
              '目标必须是已公开赛季',
            );
          const next = await tx.required(
            'UPDATE site_control SET current_season=$1,season_version=season_version+1 RETURNING current_season,season_version',
            [seasonId],
          );
          await audit(tx, ctx, a.id, 'content.season_changed', seasonId ?? 'none', {
            previous: c.control.current_season,
          });
          return next;
        }),
    );
}
