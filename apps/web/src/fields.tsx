import { useDecision } from './decision';
import { useEffect, useState } from 'react';
import { ArrowUp, ArrowDown, Eye, EyeOff, Trash2 } from 'lucide-react';
import { api, labels, type Page, type Site, type Reference } from './api';
import { RichTextEditor } from './RichTextEditor';
import type { DraftRichText } from './rich-text';
import { ChannelEditor, ReferenceOrder, type ChannelDraft } from './reusable';
export type ListItem = {
  id: string;
  kind: string;
  title: string;
  state: string;
  review: string;
  online: boolean;
  path: string;
};
export type Target = { type: string; id?: string; name?: string; url?: string };
type Button = { label: string; target?: Target; hidden?: boolean };
type Section = {
  id: string;
  type: string;
  heading?: string;
  body?: string;
  content?: DraftRichText;
  ids?: string[];
  channelIds?: string[];
  hidden?: boolean;
  buttons?: Button[];
  links?: Button[];
  mode?: string;
  image?: {
    assetId: string;
    alt?: string;
    caption?: string;
    decorative?: boolean;
    focus?: { x: number; y: number };
  };
  limit?: number;
};
export type Draft = {
  kind: string;
  title: string;
  summary?: string;
  slug?: string;
  blocks?: Section[];
  slot?: string;
  header?: Button[];
  footer?: Button[];
  visibility?: string;
  source?: Target & { assetId?: string };
  enabled?: boolean;
  tags?: string[];
  coverId?: string;
  logoId?: string;
  channels?: ChannelDraft[];
  [field: string]: unknown;
};
export type Asset = {
  id: string;
  filename: string;
  media_type: string;
  scopes: string[];
  status: string;
  version: number;
};
// Block keys are opaque identifiers. getRandomValues also works on HTTP previews.
function blockId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join(
    '',
  );
}
export function blank(kind: string): Draft {
  const base = { kind, title: '' };
  if (['page', 'post', 'season'].includes(kind))
    return { ...base, blocks: [{ id: blockId(), type: 'rich-text', content: [] }] };
  if (kind === 'resource') return { ...base, visibility: 'team' };
  return base;
}
export function useTask() {
  const [busy, set] = useState(false),
    [error, fail] = useState('');
  return {
    busy,
    error,
    async run(fn: () => Promise<void>) {
      if (busy) return;
      set(true);
      fail('');
      try {
        await fn();
      } catch (e) {
        fail((e as Error).message);
      } finally {
        set(false);
      }
    },
  };
}
export function useDirty(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const stop = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener('beforeunload', stop);
    return () => window.removeEventListener('beforeunload', stop);
  }, [dirty]);
}
function useOptions<T>(url: string | null) {
  const [options, fill] = useState<T[]>([]);
  useEffect(() => {
    if (!url) return;
    const c = new AbortController();
    async function load() {
      const all: T[] = [];
      for (let page = 1; ; page++) {
        const data = await api<Page<T>>(url + `&limit=50&page=${page}`, undefined, 'GET', c.signal);
        all.push(...data.items);
        if (all.length >= data.total || !data.items.length) break;
      }
      if (!c.signal.aborted) fill(all);
    }
    load().catch(() => {});
    return () => c.abort();
  }, [url]);
  return options;
}
function shift<T>(list: T[], i: number, step: number) {
  const next = list.slice();
  next.splice(i + step, 0, ...next.splice(i, 1));
  return next;
}
function Sort<T extends { hidden?: boolean }>({
  list,
  i,
  change,
  hide = true,
}: {
  list: T[];
  i: number;
  change: (next: T[]) => void;
  hide?: boolean;
}) {
  const ask = useDecision();
  return (
    <div className="row sort">
      <button className="icon" aria-label="上移" disabled={!i} onClick={() => change(shift(list, i, -1))}>
        <ArrowUp />
      </button>
      <button
        className="icon"
        aria-label="下移"
        disabled={i === list.length - 1}
        onClick={() => change(shift(list, i, 1))}
      >
        <ArrowDown />
      </button>
      {hide && (
        <button
          className="row"
          onClick={() => change(list.map((a, j) => (j === i ? { ...a, hidden: !a.hidden } : a)))}
        >
          {list[i].hidden ? (
            <>
              <EyeOff />
              已隐藏
            </>
          ) : (
            <>
              <Eye />
              显示中
            </>
          )}
        </button>
      )}
      <button
        className="icon"
        aria-label="移除"
        onClick={async () => {
          if (
            await ask({
              title: '从草稿中移除第 ' + (i + 1) + ' 项？',
              description: '移除只影响正在编辑的草稿，保存前可以刷新页面放弃全部未保存改动。',
              action: '移除',
            })
          )
            change(list.filter((_, j) => j !== i));
        }}
      >
        <Trash2 size={19} />
      </button>
    </div>
  );
}
function LinkEditor({
  features,
  title,
  items = [],
  docs,
  change,
  menu = false,
  max = 16,
}: {
  title: string;
  features: Site['features'];
  items?: Button[];
  docs: ListItem[];
  change: (b: Button[]) => void;
  menu?: boolean;
  max?: number;
}) {
  return (
    <div className="stack">
      <strong>{title}</strong>
      {items.map((item, i) => {
        const t = item.target;
        const set = (patch: Partial<Button>) =>
          change(items.map((a, j) => (i === j ? { ...a, ...patch } : a)));
        return (
          <div className="row order" key={i}>
            <input
              aria-label="显示文字"
              placeholder="显示文字"
              value={item.label}
              onChange={(e) => set({ label: e.target.value })}
            />
            <select
              aria-label="链接到"
              value={t?.name || t?.id || t?.type || ''}
              onChange={(e) => {
                const v = e.target.value;
                set({
                  target:
                    v === 'external'
                      ? { type: v, url: '' }
                      : v.includes('-')
                        ? {
                            type: docs.find((d) => d.id === v)?.kind === 'action' ? 'action' : 'internal',
                            id: v,
                          }
                        : { type: 'collection', name: v },
                });
              }}
            >
              <option disabled value="">
                选择目标
              </option>
              {['home', 'posts', 'members', 'resources', 'seasons']
                .filter((n) => features[n] !== false || t?.name === n)
                .map((n) => (
                  <option key={n} value={n} disabled={features[n] === false}>
                    {labels[n] || '首页'}
                    {features[n] === false && '（已停用）'}
                  </option>
                ))}
              {docs
                .filter((d) => d.path || d.kind === 'action')
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                  </option>
                ))}
              <option value="external">外部链接</option>
            </select>
            {t?.type === 'external' && (
              <input
                aria-label="外链地址"
                placeholder="https://"
                value={t.url}
                onChange={(e) => set({ target: { ...t, url: e.target.value } })}
              />
            )}
            <Sort list={items} i={i} hide={menu} change={change} />
          </div>
        );
      })}
      {items.length < max && (
        <button
          className="btn outline"
          onClick={() => change([...items, { label: '', target: { type: 'collection', name: 'home' } }])}
        >
          ＋ 添加{title}
        </button>
      )}
    </div>
  );
}
export function Fields({
  data: d,
  change,
  site,
  isNew,
  documentId,
  contributor = false,
  disabled = false,
}: {
  data: Draft;
  change: (next: Draft) => void;
  site: Site;
  isNew: boolean;
  documentId?: string;
  contributor?: boolean;
  disabled?: boolean;
}) {
  const k = d.kind,
    doc = !!d.blocks,
    assets = useOptions<Asset>(
      !contributor && (doc || k === 'resource' || k === 'site') ? '/editor/assets?status=approved' : null,
    ),
    resources = useOptions<Reference>(!contributor && doc && site.features.resources ? '/resources?' : null),
    docs = useOptions<ListItem>(
      k === 'menu' || k === 'site' || doc || k === 'resource' ? '/editor/documents?' : null,
    ).filter((a) => a.online);
  const set = (patch: Partial<Draft>) => change({ ...d, ...patch });
  const field = (name: string, label: string, type = 'text') => (
    <label>
      {label}
      <input
        value={String(d[name] ?? '')}
        type={type}
        onChange={(e) => set({ [name]: e.target.value || undefined })}
      />
    </label>
  );
  const ref = (name: string, title: string, options: Reference[]) => (
    <label>
      {title}
      <select value={String(d[name] || '')} onChange={(e) => set({ [name]: e.target.value || undefined })}>
        <option value="">不指定</option>
        {options.map((c) => (
          <option key={c.id} value={c.id}>
            {c.title}
          </option>
        ))}
      </select>
    </label>
  );
  const asset = (scope: string, title: string, id: string | undefined, select: (id: string) => void) =>
    (!contributor || id) && (
      <label>
        {title}
        <select value={id || ''} onChange={(e) => select(e.target.value)}>
          <option value="">不使用</option>
          {id && !assets.some((a) => a.id === id && a.scopes.includes(scope)) && (
            <option value={id}>原素材（待核验）</option>
          )}
          {assets
            .filter((a) => a.scopes.includes(scope))
            .map((a) => (
              <option value={a.id} key={a.id}>
                {a.filename}
              </option>
            ))}
        </select>
      </label>
    );
  const blocks = d.blocks || [];
  const richLinks = docs.filter((doc) => doc.path || doc.kind === 'action');
  return (
    <>
      <label>
        标题
        <input value={d.title} onChange={(e) => set({ title: e.target.value })} maxLength={160} />
      </label>
      {['post', 'page', 'profile', 'season', 'site', 'resource'].includes(k) && (
        <label>
          简介
          <textarea
            rows={2}
            maxLength={1000}
            value={d.summary || ''}
            onChange={(e) => set({ summary: e.target.value })}
          />
        </label>
      )}
      <div className="fields">
        {k === 'site' && (
          <>
            {field('teamNumber', '站点简称或编号（可选）')}
            {field('contact', '公共邮箱', 'email')}
            {asset('site', '站点标志（已获许可的图片）', d.logoId, (id) => set({ logoId: id || undefined }))}
          </>
        )}
        {k === 'site' && (
          <ChannelEditor
            channels={d.channels || []}
            change={(channels) => set({ channels })}
            images={assets
              .filter((item) => item.scopes.includes('site'))
              .map((item) => ({ id: item.id, title: item.filename }))}
            actions={docs.filter((item) => item.kind === 'action')}
          />
        )}
        {k === 'page' && isNew && (
          <label>
            页面位置
            <select value={d.slot || 'custom'} onChange={(e) => set({ slot: e.target.value })}>
              {Object.entries({
                custom: '自定义页面',
                home: '首页',
                about: '关于我们',
                join: '加入我们',
                partners: '合作伙伴',
                privacy: '隐私说明',
                ...(site.features.resources ? { resources: '资料分享' } : {}),
                ...(site.features.members ? { members: '成员介绍' } : {}),
              }).map(([v, t]) => (
                <option key={v} value={v}>
                  {t}
                </option>
              ))}
            </select>
          </label>
        )}
        {(doc || k === 'resource' || k === 'profile') &&
          (!d.slot || d.slot === 'custom') &&
          field('slug', '网址尾段（英文小写、数字或短横线，可留空）')}
        {doc && asset(k, '已获许可的封面', d.coverId, (id) => set({ coverId: id || undefined }))}
        {k === 'post' && (
          <>
            {field('byline', '署名')}
            {ref('categoryId', '文章分类', site.categories)}
            {ref(
              'targetPageId',
              '同时发布到带定向列表的页面',
              docs.filter((a) => a.kind === 'page'),
            )}
          </>
        )}
        {(k === 'post' || k === 'resource') &&
          site.features.seasons &&
          ref(
            'seasonId',
            '所属赛季',
            docs.filter((a) => a.kind === 'season'),
          )}
        {k === 'season' && (
          <>
            {field('starts', '开始日期', 'date')}
            {field('ends', '结束日期', 'date')}
          </>
        )}
        {k === 'profile' && field('role', '公开分工')}
        {k === 'action' && (
          <>
            {field('url', '目标网址')}
            {field('closedText', '关闭提示')}
            <label>
              状态
              <select
                value={d.enabled ? 'on' : 'off'}
                onChange={(e) => set({ enabled: e.target.value === 'on' })}
              >
                <option value="off">关闭</option>
                <option value="on">启用</option>
              </select>
            </label>
          </>
        )}
        {k === 'resource' && (
          <>
            <label>
              可见范围
              <select value={d.visibility} onChange={(e) => set({ visibility: e.target.value })}>
                <option value="team">仅内部</option>
                <option value="public">所有访客</option>
              </select>
            </label>
            {field('category', '资料分类')}
            {field('credit', '来源 / 作者')}
            {field('versionLabel', '版本号')}
            {field('license', '许可或使用条件')}
            {asset('file-' + d.visibility, '已获许可的文件', d.source?.assetId, (id) =>
              set({ source: id ? { type: 'file', assetId: id } : undefined }),
            )}
            {!d.source?.assetId && (
              <label>
                或填写 HTTPS 外链
                <input
                  value={d.source?.url || ''}
                  onChange={(e) =>
                    set({ source: e.target.value ? { type: 'external', url: e.target.value } : undefined })
                  }
                />
              </label>
            )}
          </>
        )}
      </div>
      {k === 'menu' &&
        (['header', 'footer'] as const).map((a) => (
          <LinkEditor
            features={site.features}
            key={a}
            menu
            docs={docs}
            title={a === 'header' ? '顶部导航' : '页脚导航'}
            items={d[a]}
            change={(items) => set({ [a]: items })}
          />
        ))}
      {blocks.map((b, i) => {
        const update = (patch: Partial<Section>) =>
          set({ blocks: blocks.map((x) => (x === b ? { ...b, ...patch } : x)) });
        const hero = b.type === 'hero',
          text = b.type === 'text';
        return (
          <div className="unit stack" key={b.id}>
            <div className="split">
              <b>
                {i + 1} / {labels[b.type] || (hero ? '主视觉' : text ? '图文' : b.type)}
              </b>
              <Sort list={blocks} i={i} change={(blocks) => set({ blocks })} />
            </div>
            {!b.hidden && (
              <>
                {b.type !== 'action' && (
                  <label>
                    区块标题
                    <input value={b.heading || ''} onChange={(e) => update({ heading: e.target.value })} />
                  </label>
                )}
                {(text || hero) && (
                  <>
                    <label>
                      正文
                      <textarea
                        rows={hero ? 3 : 8}
                        value={b.body || ''}
                        onChange={(e) => update({ body: e.target.value })}
                      />
                    </label>
                    {asset(k, '配图', b.image?.assetId, (id) =>
                      update({ image: id ? { assetId: id } : undefined }),
                    )}
                    <LinkEditor
                      features={site.features}
                      title="按钮"
                      docs={docs}
                      max={hero ? 2 : 24}
                      items={hero ? b.buttons : b.links}
                      change={(items) => update(hero ? { buttons: items } : { links: items })}
                    />
                  </>
                )}
                {b.type === 'rich-text' && (
                  <>
                    <RichTextEditor
                      value={b.content || []}
                      disabled={disabled}
                      onChange={(content) => update({ content })}
                      docs={richLinks}
                      features={site.features}
                    />
                    {asset(k, '正文配图', b.image?.assetId, (id) =>
                      update({ image: id ? { assetId: id } : undefined }),
                    )}
                    {b.image && (
                      <>
                        <label>
                          图片说明
                          <input
                            maxLength={1000}
                            value={b.image.caption || ''}
                            onChange={(e) => update({ image: { ...b.image!, caption: e.target.value } })}
                          />
                        </label>
                        <label className="check">
                          <input
                            type="checkbox"
                            checked={!!b.image.decorative}
                            onChange={(e) => update({ image: { ...b.image!, decorative: e.target.checked } })}
                          />
                          装饰图片
                        </label>
                        {!b.image.decorative && (
                          <label>
                            图片替代文字（若留空则使用素材的说明）
                            <input
                              maxLength={1000}
                              value={b.image.alt || ''}
                              onChange={(e) => update({ image: { ...b.image!, alt: e.target.value } })}
                            />
                          </label>
                        )}
                      </>
                    )}
                  </>
                )}
                {b.type === 'collection' && (
                  <ReferenceOrder
                    selected={b.ids || []}
                    change={(ids) => update({ ids })}
                    limit={40}
                    options={[
                      ...docs.filter(
                        (item) => item.id !== documentId && (item.kind === 'page' || item.kind === 'post'),
                      ),
                      ...resources,
                    ]}
                    label="添加已发布的页面、文章或公开资料"
                  />
                )}
                {b.type === 'channels' && (
                  <ReferenceOrder
                    selected={b.channelIds || []}
                    change={(channelIds) => update({ channelIds })}
                    limit={12}
                    options={(site.site?.channels || []).map((item) => ({ id: item.id, title: item.label }))}
                    label="选择要显示的已发布渠道"
                    empty="不指定时显示全部有效渠道"
                  />
                )}
                {b.type === 'posts' && k === 'page' && (
                  <label>
                    文章来源
                    <select value={b.mode || 'all'} onChange={(e) => update({ mode: e.target.value })}>
                      <option value="all">全部文章</option>
                      <option value="assigned">只显示发到本页的文章</option>
                      {(site.features.seasons || b.mode === 'current') && (
                        <option value="current" disabled={!site.features.seasons}>
                          当前赛季
                        </option>
                      )}
                      {b.mode === 'fixed' && (
                        <option value="fixed" disabled={!site.features.seasons}>
                          指定赛季
                        </option>
                      )}
                    </select>
                  </label>
                )}
              </>
            )}
          </div>
        );
      })}
      {doc && (
        <div className="row">
          {Object.entries({
            'rich-text': '富文本',
            text: '图文',
            hero: '主视觉',
            posts: '文章列表',
            members: '成员',
            resources: '资料',
            ...(!contributor ? { collection: '有序合集', channels: '公共渠道' } : {}),
          })
            .filter(([type]) => site.features[type] !== false)
            .map(([type, title]) => (
              <button
                className="btn outline"
                key={type}
                onClick={() => set({ blocks: [...blocks, { id: blockId(), type }] })}
              >
                ＋ {title}
              </button>
            ))}
        </div>
      )}
    </>
  );
}
