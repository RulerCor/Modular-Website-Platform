import { useDecision } from './decision';
import { useState } from 'react';
import { ArrowLeft, ArrowUpRight } from 'lucide-react';
import {
  api,
  labels,
  path,
  query,
  useApi,
  web,
  workspace,
  type Account,
  type Content,
  type Menu,
  type Page,
  type Site,
} from './api';
import { Article } from './content';
import Accounts from './accounts';
import { Links, Notice, Pager } from './shell';
import { blank, Fields, useDirty, useTask, type Draft, type ListItem } from './fields';
import { Archive, MediaLibrary } from './library';
import {
  canUsePageTemplates,
  draftStarter,
  StarterLibrary,
  StarterLinks,
  type DraftStarter,
} from './presets';
import { SiteChecks } from './site-checks';
import { ChannelsView, type ChannelView } from './reusable';
import './studio.css';
const states: Record<string, string> = {
  draft: '草稿',
  published: '已发布',
  changed: '有修改',
  locked: '禁止发布',
  withdrawn: '已撤回',
  submitted: '待审核',
  returned: '已退回',
};
const status = (d: ListItem) => states[d.review] || states[d.state];
const base = '/editor/documents';
type Doc = ListItem & { version: number; draft: number | null; feedback?: string; data: Draft };
type Preview = {
  version: number;
  preview: Content & { header?: Menu[]; footer?: Menu[]; channels?: ChannelView[] };
  errors: { message: string }[];
  affected: { title: string }[];
};
type Props = { site: Site; user: Account };
const fullDesk = (user: Account) => user.roles.some((r) => r === 'editor' || r === 'publisher');
const contributionOnly = (user: Account) => user.roles.includes('contributor') && !fullDesk(user);
function History({ id, restore }: { id: string; restore?: (rev: number) => void }) {
  const { value, error } = useApi<Page<{ rev: number; title: string; saved_at: string }>>(
    base + '/' + id + '/history?limit=50',
  );
  return (
    <details>
      <summary>最近 50 次保存</summary>
      {error && <p>{error.message}</p>}
      {value?.items.map((x) => (
        <div className="split fact" key={x.rev}>
          <span>
            v{x.rev} · {x.title} · {new Date(x.saved_at).toLocaleString()}
          </span>
          {restore && (
            <button className="btn outline" onClick={() => restore(x.rev)}>
              恢复为草稿
            </button>
          )}
        </div>
      ))}
    </details>
  );
}
function Editor({
  site,
  user,
  initial,
  kind,
  starter,
}: { initial?: Doc; kind: string; starter?: DraftStarter } & Props) {
  const [doc, setDoc] = useState(initial),
    [original] = useState(() => initial?.data ?? starter?.draft() ?? blank(kind)),
    [data, setData] = useState(original),
    [msg, info] = useState(''),
    [preview, show] = useState<Preview>();
  const task = useTask();
  const publisher = user.roles.includes('publisher'),
    dirty = data !== (doc?.data || original);
  useDirty(dirty);
  const canEdit =
    kind === 'page'
      ? canUsePageTemplates(user)
      : !['site', 'menu', 'action', 'category'].includes(kind) || publisher;
  const endpoint = base + '/' + doc?.id;
  function saved(d: Doc) {
    if (!doc) history.replaceState(null, '', web('/studio?id=' + d.id));
    setDoc(d);
    setData(d.data);
    show(undefined);
  }
  function save() {
    task.run(async () => {
      const r = doc
        ? await api<Doc>(endpoint, { expectedVersion: doc.version, data }, 'PUT')
        : await api<Doc>(base, data);
      saved(r);
      info('草稿已保存');
    });
  }
  const ask = useDecision();
  async function command(action: string, revision?: number) {
    if (!doc) return;
    let reason: string | undefined;
    if (action === 'return' || action === 'withdraw') {
      const withdrawing = action === 'withdraw';
      const note = await ask({
        title: withdrawing ? '撤回发布？' : '退回稿件？',
        description: (
          <p>
            <strong>{data.title}</strong> {withdrawing ? '将立即停止公开。' : '将退回编辑修改。'}
          </p>
        ),
        action: withdrawing ? '确认撤回' : '退回修改',
        reason: withdrawing ? '撤回原因' : '修改意见',
        danger: withdrawing,
      });
      if (!note) return;
      reason = note;
    }
    if (
      action === 'publish' &&
      !(await ask({
        title: '发布这份稿件？',
        description: (
          <p>
            <strong>{data.title}</strong>{' '}
            {data.visibility === 'team' ? '仅内部可见。' : '发布后，访客将能看到此次变更。'}
          </p>
        ),
        action: '确认发布',
      }))
    )
      return;
    if (
      action === 'restore' &&
      !(await ask({
        title: '恢复为新草稿？',
        description: (
          <p>
            将使用 <strong>v{revision}</strong> 的内容，当前线上版本保持不变。
          </p>
        ),
        action: '恢复草稿',
      }))
    )
      return;
    task.run(async () => {
      await api(endpoint + '/commands', { expectedVersion: doc.version, action, reason, revision });
      saved(await api<Doc>(endpoint));
      info(
        (
          {
            submit: '已送审',
            publish: '已发布',
            withdraw: '已撤回',
            restore: '已恢复为草稿',
            return: '已退回',
          } as Record<string, string>
        )[action],
      );
    });
  }
  function inspect() {
    task.run(async () => {
      const r = await api<Preview>(endpoint + '/preview');
      if (r.version !== doc?.version) throw Error('工作稿已有更新，请重新打开。');
      show(r);
      info('');
    });
  }
  return (
    <>
      <div className="split">
        <h1>
          {doc ? '编辑' : '新建'}
          {labels[kind]}
        </h1>
        {doc && (
          <strong>
            {status(doc)} · v{doc.version}
          </strong>
        )}
        {doc?.online && doc.path && (
          <a href={web(doc.path)} target="_blank" rel="noreferrer">
            查看线上版本 <ArrowUpRight />
          </a>
        )}
      </div>
      {starter && (
        <p>
          {!doc && <>「{starter.label}」已填入表单，保存前可自由修改。 </>}
          <a href={web(starter.back)}>{starter.backLabel}</a>
        </p>
      )}
      {doc?.feedback && <p>审核意见：{doc.feedback}</p>}
      {doc?.online &&
        doc.data.blocks?.some((b) => b.type === 'posts' && !b.hidden && b.mode === 'assigned') && (
          <button
            className="btn ink"
            disabled={task.busy || dirty}
            onClick={() =>
              task.run(async () => {
                const r = await api<Doc>(endpoint + '/posts', {});
                location.assign(web('/studio?id=' + r.id));
              })
            }
          >
            在本页写文章
          </button>
        )}
      <fieldset className="stack editor" disabled={task.busy || !canEdit}>
        <Fields
          data={data}
          site={site}
          isNew={!doc}
          documentId={doc?.id}
          contributor={contributionOnly(user)}
          disabled={task.busy || !canEdit}
          change={(d) => {
            setData(d);
            info('');
            show(undefined);
          }}
        />
      </fieldset>
      {doc && (
        <History
          key={doc.version}
          id={doc.id}
          restore={publisher && !dirty && !task.busy ? (rev) => command('restore', rev) : undefined}
        />
      )}
      <fieldset className="toolbar" disabled={task.busy}>
        <div className="row">
          {canEdit && (
            <button className="btn ink" onClick={save} disabled={!dirty && !!doc?.draft}>
              保存草稿
            </button>
          )}
          {doc && !dirty && (
            <>
              {!preview && (
                <button className="btn outline" onClick={inspect}>
                  发布预览
                </button>
              )}
              {doc.draft && doc.review === 'editing' && canEdit && (
                <button className="btn outline" onClick={() => command('submit')}>
                  送审
                </button>
              )}
              {publisher && doc.review === 'submitted' && (
                <button className="btn outline" onClick={() => command('return')}>
                  退回
                </button>
              )}
              {publisher && doc.draft && doc.review !== 'returned' && (
                <button className="btn" onClick={() => command('publish')}>
                  发布
                </button>
              )}
              {publisher && doc.online && <button onClick={() => command('withdraw')}>撤回</button>}
            </>
          )}
          <span role={task.error ? 'alert' : 'status'}>
            {task.busy ? '处理中…' : task.error || msg || (dirty ? '尚未保存' : '')}
          </span>
        </div>
      </fieldset>
      {preview && (
        <section className="review">
          <div className="split">
            <h2>草稿预览</h2>
            <button className="btn outline" onClick={() => show(undefined)}>
              关闭预览
            </button>
          </div>
          {preview.errors.map((e, i) => (
            <p key={i} role="alert">
              {e.message}
            </p>
          ))}
          {!!preview.affected.length && <p>关联内容：{preview.affected.map((x) => x.title).join('、')}</p>}
          {preview.preview.header ? (
            <div className="stack">
              <Links links={[...preview.preview.header, ...(preview.preview.footer || [])]} />
            </div>
          ) : kind === 'site' && preview.preview.channels ? (
            <section>
              <h2>{preview.preview.title}</h2>
              <p>{preview.preview.summary}</p>
              <ChannelsView channels={preview.preview.channels} />
            </section>
          ) : (
            <Article site={site} content={preview.preview} preview />
          )}
        </section>
      )}
    </>
  );
}
function newDocumentKinds({ site, user }: Props) {
  if (contributionOnly(user)) return ['post'];
  return [
    'post',
    ...(canUsePageTemplates(user) ? ['page'] : []),
    ...(site.features.resources ? ['resource'] : []),
    ...(site.features.seasons ? ['season'] : []),
    ...(user.roles.includes('publisher') ? ['menu', 'site', 'category', 'action'] : []),
  ];
}
function Desk({ site, user }: Props) {
  const filter = new URLSearchParams(query);
  for (const [key, value] of [...filter]) if (!value) filter.delete(key);
  const result = useApi<Page<ListItem>>(base + '?' + filter);
  const publish = user.roles.includes('publisher');
  const kinds = newDocumentKinds({ site, user });
  return (
    <>
      <h1>内容工作台</h1>
      {contributionOnly(user) && <p>这里仅显示你的文章。送审后由编辑复核、补充素材或发布。</p>}
      <div className="row">
        {kinds
          .filter(
            (k) =>
              !['menu', 'site'].includes(k) || !(k === 'site' ? site.site : site.navigation.header.length),
          )
          .map((k) => (
            <a key={k} className={'btn ' + (k === 'post' ? '' : 'ink')} href={web('/studio?new=' + k)}>
              ＋ {labels[k]}
            </a>
          ))}
        <StarterLinks site={site} user={user} />
      </div>
      <form className="row filters">
        <input
          type="search"
          name="q"
          aria-label="搜索稿件"
          placeholder="标题或网址"
          defaultValue={query.get('q') || ''}
        />
        <select name="kind" aria-label="内容类型" defaultValue={query.get('kind') || ''}>
          <option value="">全部类型</option>
          {[...kinds, ...(publish && site.features.members ? ['profile'] : [])].map((k) => (
            <option value={k} key={k}>
              {labels[k]}
            </option>
          ))}
        </select>
        <select name="state" aria-label="状态" defaultValue={query.get('state') || ''}>
          <option value="">全部状态</option>
          {Object.entries(states).map(([v, t]) => (
            <option key={v} value={v}>
              {t}
            </option>
          ))}
        </select>
        <button className="btn outline">筛选</button>
      </form>
      {result.value ? (
        <>
          <div className="entries">
            {result.value.items.map((d) => (
              <a key={d.id} className="split editRow" href={web('/studio?id=' + d.id)}>
                <span>
                  {labels[d.kind]} / <b>{d.title || '未命名'}</b>
                </span>
                <span>
                  {status(d)} <ArrowUpRight />
                </span>
              </a>
            ))}
          </div>
          {!result.value.total && <p>没有符合条件的稿件。</p>}
          <Pager {...result.value} />
        </>
      ) : (
        <Notice error={result.error} />
      )}
    </>
  );
}
export default function Studio(props: Props) {
  const id = query.get('id'),
    kind = query.get('new'),
    library = query.get('starter');
  const doc = useApi<Doc>(id && path === '/studio' ? base + '/' + id : null);
  const starter = !id && kind ? draftStarter(query, kind, props.site, props.user) : undefined;
  return (
    <div className="work">
      <div className="row">
        <a href={web('/')}>
          <ArrowLeft /> {workspace ? '工作区首页' : '官网'}
        </a>
        {fullDesk(props.user) && (
          <>
            <a href={web('/studio')}>全部稿件</a>
            <a href={web('/studio?media=1')}>素材库</a>
          </>
        )}
        {contributionOnly(props.user) && <a href={web('/studio')}>我的稿件</a>}
        {props.user.roles.includes('publisher') && <a href={web('/studio?checks=1')}>上线检查</a>}
        {props.site.features.members && props.user.roles.includes('archivist') && (
          <a href={web('/archive')}>成员档案</a>
        )}
        {props.user.roles.includes('admin') && <a href={web('/accounts')}>账号管理</a>}
      </div>
      {path === '/accounts' ? (
        <Accounts />
      ) : path === '/archive' ? (
        <Archive />
      ) : query.has('media') ? (
        fullDesk(props.user) ? (
          <MediaLibrary publisher={props.user.roles.includes('publisher')} features={props.site.features} />
        ) : (
          <p role="alert">当前账号无法打开素材库。</p>
        )
      ) : query.has('checks') ? (
        props.user.roles.includes('publisher') ? (
          <SiteChecks documentHref={(docId) => web('/studio?id=' + docId)} />
        ) : (
          <p role="alert">上线检查仅对发布员开放。</p>
        )
      ) : id && !doc.value ? (
        <Notice error={doc.error} />
      ) : !id && kind && !newDocumentKinds(props).includes(kind) ? (
        <p role="alert">
          当前站点或账号不支持创建此类内容。<a href={web('/studio')}>返回内容工作台</a>
        </p>
      ) : starter === null ? (
        <p role="alert">
          当前站点或账号无法使用此预设或模板。<a href={web('/studio')}>返回内容工作台</a>
        </p>
      ) : doc.value || kind ? (
        <Editor {...props} initial={doc.value} kind={doc.value?.kind || kind!} starter={starter} />
      ) : library !== null ? (
        <StarterLibrary {...props} view={library} preset={query.get('preset')} />
      ) : (
        <Desk {...props} />
      )}
    </div>
  );
}
