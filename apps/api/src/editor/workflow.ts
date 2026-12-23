import { randomUUID } from 'node:crypto';
import {
  audit,
  expectVersion,
  found,
  may,
  permit,
  requireThat,
  type Actor,
  type Context,
} from '../core/shared.js';
import { recordDenial } from '../core/revocation.js';
import type { Tx } from '../core/db.js';
import { catalog } from '../catalog/snapshot.js';
import { detail } from '../catalog/view.js';
import { enabledContent, pathFor, references, type Draft, type Kind } from './model.js';
import { publicationIssues } from './validate.js';

export interface Document {
  id: string;
  kind: Kind;
  version: number;
  draft: number | null;
  released: number | null;
  online: boolean;
  locked: boolean;
  review: 'editing' | 'submitted' | 'returned' | 'none';
  feedback: string | null;
  path: string | null;
  first_publication: Date | null;
  last_publication: Date | null;
  updated_at: Date;
  updated_by: string | null;
  owner_id: string | null;
}
const columns =
  'id,kind,version,draft,released,online,locked,review,feedback,path,first_publication,last_publication,updated_at,updated_by';
export const projection =
  columns
    .split(',')
    .map((k) => `d.${k}`)
    .join(',') + ',o.owner_id';
export const documentsWithOwners = 'documents d LEFT JOIN post_owners o ON o.doc_id=d.id';
export async function document(tx: Tx, id: string) {
  return found(
    await tx.one<Document>(`SELECT ${projection} FROM ${documentsWithOwners} WHERE d.id=$1`, [id]),
    '未找到该内容',
  );
}
export async function revision(tx: Tx, id: string, rev: number): Promise<Draft> {
  return found(
    await tx.one<{ payload: Draft }>('SELECT payload FROM revisions WHERE doc_id=$1 AND rev=$2', [id, rev]),
    '版本不存在',
  ).payload;
}
export async function latest(tx: Tx, doc: Document) {
  return revision(tx, doc.id, (doc.draft ?? doc.released)!);
}
export function stateOf(doc: Document) {
  if (doc.locked) return 'locked';
  if (doc.online) return doc.draft ? 'changed' : 'published';
  return doc.released ? 'withdrawn' : 'draft';
}
export function present<T extends Document>(row: T) {
  const { owner_id: _owner, ...doc } = row;
  return { ...doc, state: stateOf(row) };
}
export function scopedContributor(a: Actor) {
  return may(a, 'contributor') && !may(a, 'editor');
}
function ownsPost(a: Actor, doc: Document) {
  return doc.kind === 'post' && doc.owner_id === a.id && may(a, 'contributor');
}
export function readable(a: Actor, doc: Document) {
  return doc.kind === 'profile'
    ? may(a, 'publisher') || may(a, 'archivist')
    : may(a, 'editor') || ownsPost(a, doc);
}
export function canRead(a: Actor, doc: Document) {
  if (readable(a, doc)) return;
  requireThat(!scopedContributor(a), 404, 'NOT_FOUND', '未找到该内容');
  permit(a, ...(doc.kind === 'profile' ? (['publisher', 'archivist'] as const) : (['editor'] as const)));
}
export function canEdit(a: Actor, kind: Kind, doc?: Document) {
  if (doc && scopedContributor(a)) canRead(a, doc);
  if (kind === 'post' && (doc ? ownsPost(a, doc) : may(a, 'contributor'))) return;
  if (['site', 'menu', 'action', 'category'].includes(kind)) permit(a, 'publisher');
  else if (kind === 'profile') permit(a, 'publisher', 'archivist');
  else permit(a, 'editor');
}

function checkContributorAssets(data: Draft, prior?: Draft) {
  // A reviewer can add media to the same article. The contributor can retain or remove those references,
  // but cannot attach another asset or reuse an attachment elsewhere. Count hidden references too.
  const keys = (d: Draft) =>
    references(d, true).assets.map(({ id, path }) => {
      const block = /^blocks\.(\d+)\.(.+)$/.exec(path);
      const field =
        block && 'blocks' in d
          ? ['block', d.blocks[Number(block[1])]?.id, block[2]!.replace(/^images\.\d+$/, 'images')]
          : [path];
      return JSON.stringify([id, ...field]);
    });
  const retained = new Map<string, number>();
  for (const key of prior ? keys(prior) : []) retained.set(key, (retained.get(key) ?? 0) + 1);
  for (const key of keys(data)) {
    const count = retained.get(key) ?? 0;
    requireThat(count > 0, 403, 'ASSET_ATTACH_FORBIDDEN', '投稿人不能添加素材，请联系内容编辑');
    retained.set(key, count - 1);
  }
}
function prepare(data: Draft, id: string, old?: Draft) {
  if (data.kind === 'page' && old?.kind === 'page')
    requireThat(old.slot === data.slot, 409, 'SLOT_FIXED', '页面用途不能直接更换，请新建页面');
  if (
    data.kind === 'page' ||
    data.kind === 'post' ||
    data.kind === 'resource' ||
    data.kind === 'profile' ||
    data.kind === 'season'
  ) {
    data.slug ||= (old && 'slug' in old && old.slug) || id.slice(0, 12);
  }
}
async function store(tx: Tx, ctx: Context, a: Actor, id: string, rev: number, data: Draft) {
  await tx.query('INSERT INTO revisions(doc_id,rev,payload,author_id,saved_at) VALUES($1,$2,$3,$4,$5)', [
    id,
    rev,
    JSON.stringify(data),
    a.id,
    ctx.now(),
  ]);
  // Only trim superseded autosaves; keep published revisions and current work.
  await tx.query(
    `DELETE FROM revisions WHERE doc_id=$1 AND rev IN (SELECT rev FROM revisions WHERE doc_id=$1 AND released_at IS NULL ORDER BY rev DESC OFFSET 20)`,
    [id],
  );
}
export async function create(tx: Tx, ctx: Context, a: Actor, data: Draft, personId?: string) {
  canEdit(a, data.kind);
  if (scopedContributor(a) && data.kind === 'post') checkContributorAssets(data);
  requireThat(data.kind !== 'profile' || personId, 422, 'ROSTER_LINK_REQUIRED', '请从成员档案创建公开简介');
  requireThat(enabledContent(data, ctx.config), 404, 'MODULE_DISABLED', '该模块未启用');
  const id = randomUUID();
  prepare(data, id);
  await tx.query(
    `INSERT INTO documents(id,kind,person_id,draft,updated_at,updated_by) VALUES($1,$2,$3,1,$4,$5)`,
    [id, data.kind, personId ?? null, ctx.now(), a.id],
  );
  if (data.kind === 'post')
    await tx.query('INSERT INTO post_owners(doc_id,owner_id) VALUES($1,$2)', [id, a.id]);
  await store(tx, ctx, a, id, 1, data);
  await audit(tx, ctx, a.id, 'content.created', id, { kind: data.kind });
  return { ...present(await document(tx, id)), data };
}
export async function save(
  tx: Tx,
  ctx: Context,
  a: Actor,
  doc: Document,
  data: Draft,
  expected: number,
  restoreFrom?: number,
) {
  canEdit(a, doc.kind, doc);
  expectVersion(doc.version, expected);
  requireThat(data.kind === doc.kind, 422, 'TYPE_FIXED', '不能更换内容类型');
  requireThat(enabledContent(data, ctx.config), 404, 'MODULE_DISABLED', '该模块未启用');
  const prior = await latest(tx, doc);
  if (scopedContributor(a) && data.kind === 'post') checkContributorAssets(data, prior);
  prepare(data, doc.id, prior);
  if (restoreFrom && 'slug' in prior && 'slug' in data) data.slug = prior.slug;
  const v = doc.version + 1;
  await store(tx, ctx, a, doc.id, v, data);
  await tx.query(
    `UPDATE documents SET version=$2,draft=$2,review='editing',feedback=NULL,updated_at=$3,updated_by=$4 WHERE id=$1`,
    [doc.id, v, ctx.now(), a.id],
  );
  if (restoreFrom) await audit(tx, ctx, a.id, 'content.restored', doc.id, { restoreFrom, v });
  return { ...present(await document(tx, doc.id)), data };
}
export async function preparePreview(
  tx: Tx,
  ctx: Context,
  a: Actor,
  doc: Document,
  rev?: number,
  asCurrent = false,
) {
  canRead(a, doc);
  const textOnly = doc.kind === 'post' && scopedContributor(a);
  const n = rev ?? doc.draft ?? doc.released!;
  const data = await revision(tx, doc.id, n),
    c = await catalog(tx, ctx);
  const errors = await publicationIssues(tx, ctx, c, doc.id, n, data);
  if (doc.locked) errors.push({ field: 'locked', message: '此内容已紧急禁发' });
  const old = c.entries.get(doc.id)?.data;
  const now = ctx.now();
  const item = {
    id: doc.id,
    data,
    path: pathFor(data, doc.id),
    revision: n,
    first_publication: doc.first_publication ?? now,
    last_publication: now,
  };
  c.entries.set(doc.id, item);
  c.preview = !textOnly;
  if (asCurrent && data.kind === 'season') c.currentSeason = doc.id;
  const view = textOnly ? { ...c, assets: new Map() } : c;
  const changedFields = Object.keys({ ...old, ...data }).filter(
    (k) => JSON.stringify(Reflect.get(old ?? {}, k)) !== JSON.stringify(Reflect.get(data, k)),
  );
  const affected = [...c.entries.values()]
    .filter((e) => references(e.data).refs.some((r) => r.id === doc.id))
    .map((e) => ({ id: e.id, title: e.data.title, path: e.path }));
  return {
    version: doc.version,
    revision: n,
    errors,
    changedFields,
    affected,
    preview: detail(view, item),
    simulatedHome:
      asCurrent && !textOnly
        ? (Array.from(c.entries.values())
            .filter((x) => x.path === '/')
            .map((x) => detail(c, x))[0] ?? null)
        : undefined,
  };
}
export async function release(tx: Tx, ctx: Context, a: Actor, doc: Document) {
  permit(a, 'publisher');
  requireThat(!doc.locked, 409, 'LOCKED', '紧急下线内容需管理员先解除禁发');
  requireThat(doc.draft, 409, 'NO_DRAFT', '暂无可发布草稿；已撤内容请先恢复到草稿');
  requireThat(doc.review !== 'returned', 409, 'RETURNED', '请先修改被退回的稿件');
  const d = await latest(tx, doc),
    c = await catalog(tx, ctx);
  const errors = await publicationIssues(tx, ctx, c, doc.id, doc.draft, d);
  requireThat(!errors.length, 422, 'PUBLISH_BLOCKED', '发布前请修正以下问题', errors);
  const path = pathFor(d, doc.id),
    now = ctx.now();
  if (path)
    await tx.query('INSERT INTO paths(path,doc_id) VALUES($1,$2) ON CONFLICT(path) DO NOTHING', [
      path,
      doc.id,
    ]);
  await tx.query('UPDATE revisions SET released_at=$3 WHERE doc_id=$1 AND rev=$2', [doc.id, doc.draft, now]);
  await tx.query(
    `UPDATE documents SET released=draft,draft=NULL,online=true,review='none',feedback=NULL,
    version=version+1,path=$2,updated_at=$3,updated_by=$4,first_publication=coalesce(first_publication,$3),last_publication=$3
    WHERE id=$1`,
    [doc.id, path, now, a.id],
  );
  if (doc.online) await recordDenial(ctx, tx, a.id, 'document', doc.id);
  await audit(tx, ctx, a.id, 'content.published', doc.id, {
    revision: doc.draft,
    ...(d.kind === 'profile' ? {} : { path }),
  });
}
export async function takeDown(tx: Tx, ctx: Context, a: Actor, doc: Document, lock: boolean, why: string) {
  permit(a, ...(lock ? ['publisher' as const, 'admin' as const] : ['publisher' as const]));
  if (!lock) {
    requireThat(doc.online, 409, 'OFFLINE', '内容尚未发布或已撤回');
    requireThat(
      doc.path !== '/' && doc.path !== '/privacy' && doc.kind !== 'site',
      409,
      'PROTECTED_PAGE',
      '必要页面请原位更新或紧急下线',
    );
  }
  const active = await tx.one('SELECT 1 FROM site_control WHERE current_season=$1', [doc.id]);
  if (active) {
    requireThat(lock, 409, 'CURRENT_SEASON', '请先取消或切换当前赛季');
    await tx.query('UPDATE site_control SET current_season=NULL,season_version=season_version+1');
  }
  await tx.query(
    'UPDATE documents SET online=false,locked=$2,version=version+1,updated_at=$3,updated_by=$4 WHERE id=$1',
    [doc.id, lock, ctx.now(), a.id],
  );
  await recordDenial(ctx, tx, a.id, lock ? 'lock' : 'document', doc.id);
  await audit(tx, ctx, a.id, lock ? 'emergency.locked' : 'content.withdrawn', doc.id, { reason: why });
}
export async function review(
  tx: Tx,
  ctx: Context,
  a: Actor,
  doc: Document,
  action: 'submit' | 'return' | 'discard' | 'unlock',
  reason?: string,
) {
  if (action === 'unlock') {
    permit(a, 'admin');
    requireThat(doc.locked, 409, 'NOT_LOCKED', '此内容未被锁定');
    await tx.query(
      'UPDATE documents SET locked=false,version=version+1,updated_at=$2,updated_by=$3 WHERE id=$1',
      [doc.id, ctx.now(), a.id],
    );
  } else {
    canEdit(a, doc.kind, doc);
    if (action === 'discard' && doc.kind === 'post') permit(a, 'editor');
    requireThat(doc.draft, 409, 'NO_DRAFT', '需要工作稿');
    if (action === 'discard') {
      requireThat(
        doc.released && (may(a, 'publisher') || doc.updated_by === a.id),
        409,
        'CANNOT_DISCARD',
        '仅可放弃有历史版本的自己的修改',
      );
    }
    if (action === 'return') {
      permit(a, 'publisher');
      requireThat(doc.review === 'submitted', 409, 'NOT_SUBMITTED', '此版本未送审');
    }
    if (action === 'submit') requireThat(doc.review === 'editing', 409, 'NOT_EDITING', '请先保存新稿');
    const next = { discard: 'none', submit: 'submitted', return: 'returned' }[action];
    await tx.query(
      `UPDATE documents SET review=$2,feedback=$3,draft=CASE WHEN $4 THEN NULL ELSE draft END,
      version=version+1,updated_at=$5,updated_by=$6 WHERE id=$1`,
      [doc.id, next, reason ?? null, action === 'discard', ctx.now(), a.id],
    );
  }
  await audit(tx, ctx, a.id, action === 'unlock' ? 'emergency.unlocked' : 'content.' + action, doc.id, {
    revision: doc.draft,
    ...(action === 'unlock' ? { reason } : {}),
  });
}
