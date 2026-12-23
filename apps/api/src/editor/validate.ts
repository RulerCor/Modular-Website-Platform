import type { Catalog } from '../catalog/snapshot.js';
import { usable } from '../catalog/snapshot.js';
import type { Tx } from '../core/db.js';
import { digest, type Context } from '../core/shared.js';
import {
  acceptsPosts,
  enabledContent,
  pathFor,
  references,
  richLines,
  richText,
  type Draft,
  type Link,
} from './model.js';

export interface Issue {
  field: string;
  message: string;
}
export async function publicationIssues(tx: Tx, ctx: Context, c: Catalog, id: string, rev: number, d: Draft) {
  const errors: Issue[] = [];
  const problem = (field: string, message: string) => errors.push({ field, message });
  // Keeping an existing reference to a disabled extension must not prevent editing a generic page.
  // Its data survives a disable/re-enable cycle, but has no public output while switched off.
  const extensionsOff = Object.values(ctx.config.features).includes(false);
  const previous = extensionsOff
    ? (
        await tx.one<{ data: Draft }>(
          `SELECT r.payload data FROM documents d JOIN revisions r ON d.id=r.doc_id AND d.released=r.rev WHERE d.id=$1`,
          [id],
        )
      )?.data
    : undefined;
  const previousRefs = previous && references(previous);
  const { refs, assets } = references(d);
  const missing = refs.filter(
    (ref) => !c.entries.has(ref.id) && previousRefs?.refs.some((old) => old.id === ref.id),
  );
  const disabled = new Map<string, Draft['kind']>();
  if (missing.length) {
    const targets = await tx.query<{ id: string; kind: Draft['kind']; slot: string | null }>(
      `SELECT d.id,d.kind,r.payload->>'slot' slot FROM documents d
        JOIN revisions r ON r.doc_id=d.id AND r.rev=d.released
        WHERE d.id=ANY($1::uuid[]) AND d.online AND NOT d.locked`,
      [missing.map((ref) => ref.id)],
    );
    for (const target of targets)
      if (!enabledContent(target, ctx.config)) disabled.set(target.id, target.kind);
  }
  if (!enabledContent(d, ctx.config)) problem('kind', '模块未启用');
  if (!d.title) problem('title', '请填写标题或展示名');
  if (c.control.frozen) problem('site', '全站已暂停发布');
  const path = pathFor(d, id);
  if (
    path &&
    (await tx.one(
      'SELECT 1 FROM paths WHERE path=$1 AND doc_id<>$2 UNION ALL SELECT 1 FROM retired_paths WHERE digest=$3',
      [path, id, digest(path)],
    ))
  )
    problem('slug', '网址已被其他页面或旧链接占用');
  if (d.kind === 'site' && !d.contact) problem('contact', '需要可用的公共联系邮箱');
  if (d.kind === 'profile') {
    const allowed = await tx.one(
      `SELECT 1 FROM profile_grants g JOIN documents d ON d.id=g.doc_id JOIN people p ON d.person_id=p.id
      WHERE g.doc_id=$1 AND g.rev=$2 AND NOT g.revoked AND g.expires_at>$3 AND NOT p.archived`,
      [id, rev, c.at],
    );
    if (!allowed) problem('consent', '需档案员核实本次公开版本的授权');
    if (!d.role) problem('role', '请填写公开分工');
  }
  if (d.kind === 'action') {
    if (d.enabled && !d.url) problem('url', '开放的入口需要目标网址');
    if (d.enabled && d.purpose !== 'other' && !d.endsAt) problem('endsAt', '招新与合作必须有截止时间');
    if (d.startsAt && d.endsAt && new Date(d.startsAt) >= new Date(d.endsAt))
      problem('endsAt', '截止时间必须晚于开始时间');
    if (d.enabled && d.endsAt && new Date(d.endsAt) <= c.at)
      problem('endsAt', '入口已过期，请关闭或修改截止时间');
  }
  if (d.kind === 'season') {
    if (!d.starts || !d.ends || d.ends < d.starts) problem('ends', '请核对赛季起止日期');
    if (!d.summary) problem('summary', '请填写赛季介绍');
  }
  if (d.kind === 'post') {
    if (!d.categoryId) problem('categoryId', '请选择文章分类');
    if (d.targetPageId) {
      const page = c.entries.get(d.targetPageId);
      const retained =
        previous?.kind === 'post' &&
        previous.targetPageId === d.targetPageId &&
        disabled.get(d.targetPageId) === 'page';
      if (!retained && (!page || !acceptsPosts(page.data)))
        problem('targetPageId', '目标页未公开或没有接收文章的列表');
    }
  }
  if (d.kind === 'resource') {
    for (const field of ['versionLabel', 'category', 'license', 'credit', 'source'] as const)
      if (!d[field]) problem(field, '请补全版本、分类、许可、来源及文件或外链');
    if (d.expiresAt && new Date(d.expiresAt) <= c.at) problem('expiresAt', '资料公开期限已过');
  }
  function checkLink(item: Link | undefined, field: string) {
    if (
      item?.type === 'collection' &&
      item.name !== 'home' &&
      item.name !== 'posts' &&
      !ctx.config.features[item.name] &&
      !previousRefs?.collections.has(item.name)
    )
      problem(field, '此模块已关闭');
    if (item?.type === 'external')
      for (const row of c.entries.values()) {
        if (row.data.kind === 'action' && row.data.endsAt && row.data.url === item.url)
          problem(field, '限时链接必须引用行动入口');
      }
  }
  if (d.kind === 'site')
    d.channels?.forEach((channel, i) => checkLink(channel.target, `channels.${i}.target`));
  if (d.kind === 'menu')
    for (const area of ['header', 'footer'] as const)
      d[area].forEach((item, i) => {
        if (item.hidden) return;
        if (!item.target && !item.children.length) problem(`${area}.${i}`, '菜单必须有目标或子项');
        checkLink(item.target, `${area}.${i}`);
        item.children.forEach((child, j) => checkLink(child.target, `${area}.${i}.children.${j}`));
      });
  if ('blocks' in d) {
    d.blocks.forEach((block, i) => {
      if (block.type === 'collection' && !block.hidden && block.ids.includes(id))
        problem(`blocks.${i}.ids`, '合集不能收录当前页面或文章本身');
    });
    const visible = d.blocks.filter((b) => !b.hidden);
    if (
      d.kind === 'page' &&
      (d.slot === 'members' || d.slot === 'resources') &&
      !visible.some((b) => b.type === d.slot)
    )
      problem('blocks', '集合页面需要相应的成员或资料列表区块');
    if (!visible.length && !(d.kind === 'season' && (d.robots.length || d.events.length)))
      problem('blocks', '至少需要一个可见内容区块');
    if (new Set(d.blocks.map((b) => b.id)).size !== d.blocks.length) problem('blocks', '区块编号不能重复');
    if (visible.filter((b) => b.type === 'hero').length > 1) problem('blocks', '主视觉最多一处');
    if (visible.filter((b) => b.type === 'posts' && b.mode === 'assigned').length > 1)
      problem('blocks', '最多一个定向接收区');
    d.blocks.forEach((b, i) => {
      if (b.hidden) return;
      const f = `blocks.${i}`;
      const wasPresent =
        previous &&
        'blocks' in previous &&
        previous.blocks.some((old) => old.id === b.id && old.type === b.type && !old.hidden);
      if (b.type === 'hero' || b.type === 'text') {
        if (!b.body.trim() && !b.heading && !b.image) problem(f, '请补全图文内容');
        (b.type === 'hero' ? b.buttons : b.links).forEach((btn, j) =>
          checkLink(btn.target, `${f}.links.${j}`),
        );
      }
      if (b.type === 'rich-text') {
        if (!richText(b.content).trim() && !b.heading && !b.image) problem(f, '请补全图文内容');
        for (const { line, path } of richLines(b.content))
          line.forEach((run, j) => {
            if (run.type === 'text') checkLink(run.target, `${f}.content.${path}.${j}.target`);
          });
      }
      if (b.type === 'gallery' && !b.images.length) problem(f, '请选择图片');
      if (b.type === 'action' && !b.actionId) problem(f, '请选择行动入口');
      if (b.type === 'cards' && (!b.ids.length || new Set(b.ids).size !== b.ids.length))
        problem(f, '请选择互不重复的目标');
      if (b.type === 'facts') {
        if (!b.entries.length) problem(f, '请填写事实或来源');
        b.entries.forEach((entry, j) => {
          if (entry.value !== undefined && (!entry.unit || !entry.method || !entry.source))
            problem(`${f}.entries.${j}`, '数字须含单位、口径和来源');
        });
      }
      if (b.type === 'posts') {
        if (b.mode === 'assigned' && (d.kind !== 'page' || b.categoryId || b.seasonId))
          problem(f, '定向接收区仅支持独立页面，不能再过滤分类或赛季');
        if (d.kind === 'season' && b.mode !== 'all')
          problem(f, '赛季详情的列表自动锁定本赛季，请使用默认范围');
        if (b.mode === 'fixed' && !b.seasonId) problem(f, '请指定赛季');
        if (b.mode === 'current' && !ctx.config.features.seasons && !wasPresent) problem(f, '赛季模块未启用');
      }
      if ((b.type === 'members' || b.type === 'resources') && !ctx.config.features[b.type] && !wasPresent)
        problem(f, '对应模块未启用');
    });
  }
  for (const use of refs) {
    const r = c.entries.get(use.id);
    const prior = disabled.get(use.id);
    if (prior && use.allowed.includes(prior)) continue;
    if (use.id === id || !r || !use.allowed.includes(r.data.kind))
      problem(use.path, '关联对象不存在、已撤回、范围不符或类型错误');
  }
  for (const a of assets) {
    const info = usable(c, a.id, a.scope);
    if (!info) problem(a.path, '文件不存在、未核准、已过期或未授权此用途');
    else if (info.media_type === 'image' && !a.decorative && !(a.alt || info.alt))
      problem(a.path, '非装饰图片需要替代说明');
  }
  return errors;
}
