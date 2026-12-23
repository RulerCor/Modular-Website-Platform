import { Hero } from './hero';
import { ArrowRight, ArrowUpRight, Download, LockKeyhole } from 'lucide-react';
import {
  date,
  labels,
  path,
  query,
  useApi,
  web,
  workspace,
  type Site,
  type Media,
  type Block,
  type Content,
  type Page,
} from './api';
import { Notice, Target, Pager, SearchBox } from './shell';
import { RichTextBody } from './RichTextBody';
import { richText } from './rich-text';
import { ChannelsView } from './reusable';

function Picture({ m }: { m: Media }) {
  return (
    <figure>
      <img src={m.url} alt={m.alt} loading="lazy" />
      {(m.caption || m.credit) && (
        <figcaption>{[m.caption, m.credit].filter(Boolean).join(' · ')}</figcaption>
      )}
    </figure>
  );
}
export function Rows({ items }: { items: Content[] }) {
  return (
    <div className="entries">
      {items.map((c) => (
        <a key={c.id} href={web(c.path)} className="entry">
          {c.cover && <img src={c.cover.thumbnail} alt={c.cover.alt} loading="lazy" />}
          <div className="stamp">
            {c.kind === 'post'
              ? date(c.publishedAt)
              : c.kind === 'season'
                ? c.starts?.slice(0, 4)
                : c.role || labels[c.kind]}
            {c.visibility === 'team' && <LockKeyhole size={18} />}
          </div>
          <div>
            <h3>{c.title}</h3>
            <div className="row">
              {[
                c.current ? '本赛季' : '',
                c.versionLabel,
                typeof c.category === 'string' ? c.category : c.category?.title,
                c.season?.title,
                ...(c.skills || []),
                ...(c.tags || []),
              ]
                .filter(Boolean)
                .map((v, i) => (
                  <span key={i}>{v}</span>
                ))}
            </div>
          </div>
          <ArrowUpRight className="go" />
        </a>
      ))}
    </div>
  );
}
export function Blocks({ blocks, site }: { blocks: Block[]; site: Site }) {
  return (
    <>
      {blocks.map((b) => {
        const more = ['posts', 'members', 'resources'].includes(b.type) && b.more !== false;
        const filter = new URLSearchParams(b.filter).toString();
        return (
          <section className="piece" key={b.id}>
            {(b.heading || more) && (
              <div className="split">
                <h2>{b.heading || labels[b.type]}</h2>
                {more && (
                  <a href={web('/' + b.type + (filter ? '?' + filter : ''))}>
                    查看全部 <ArrowRight size={20} />
                  </a>
                )}
              </div>
            )}
            {b.items &&
              (b.type === 'collection' ? (
                <ol className="reusable-collection">
                  {b.items.map((item) => (
                    <li key={item.id}>
                      <a href={web(item.path)}>{item.title}</a>
                      {item.summary && <p>{item.summary}</p>}
                    </li>
                  ))}
                </ol>
              ) : (
                <Rows items={b.items} />
              ))}
            {b.channels && <ChannelsView channels={b.channels} />}
            {b.body && <p className={'copy ' + b.style}>{b.body}</p>}
            {b.type === 'rich-text' && b.content && <RichTextBody content={b.content} />}
            {b.image && <Picture m={b.image} />}
            {b.images && (
              <div className="gallery">
                {b.images.map((m, i) => (
                  <Picture key={i} m={m} />
                ))}
              </div>
            )}
            {(b.buttons || b.links || b.action) && (
              <div className="row">
                {(b.buttons || b.links || [b.action!]).map((l, i) => (
                  <Target key={i} link={l} className="btn ink" />
                ))}
              </div>
            )}
            {b.entries?.map((e, i) => (
              <div key={i} className="fact">
                <b>
                  {e.date} {e.title} {e.value}
                  {e.unit}
                </b>
                <p>
                  {e.detail} {e.method}
                </p>
                {e.source && (
                  <a href={e.source}>
                    查看来源 <ArrowUpRight size={16} />
                  </a>
                )}
              </div>
            ))}
            {![
              'hero',
              'text',
              'rich-text',
              'posts',
              'members',
              'resources',
              'gallery',
              'cards',
              'collection',
              'channels',
              'facts',
              'action',
            ].includes(b.type) && <p>此内容需要新版页面支持，请联系 {site.site?.contact || '管理员'}。</p>}
          </section>
        );
      })}
    </>
  );
}
function Mast({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="mast">
      <div className="wrap">
        <div className="call">
          <i />
          {subtitle}
        </div>
        <h1>{title}</h1>
      </div>
    </div>
  );
}
export function Article({
  content: c,
  site,
  preview = false,
}: {
  content: Content;
  site: Site;
  preview?: boolean;
}) {
  const hero = c.slot === 'home' && c.blocks?.[0]?.type === 'hero' && c.blocks[0];
  return (
    <>
      {hero && <Hero block={hero} site={site} />}
      {!hero && (
        <Mast
          title={c.title}
          subtitle={
            c.kind === 'page'
              ? site.site?.title || labels.page
              : labels[c.kind] + (c.visibility === 'team' ? ' · 仅限内部' : '')
          }
        />
      )}
      <div id="feed" className={'wrap paper ' + (hero ? '' : 'article')}>
        {!hero && (
          <>
            <div className="row">
              {c.kind === 'post' && (
                <span>
                  {c.byline} · {date(c.publishedAt)}
                </span>
              )}
              {c.season && <a href={web(c.season.path)}>{c.season.title}</a>}
              {c.starts && (
                <b>
                  {c.starts} — {c.ends}
                </b>
              )}
              {c.role && (
                <b>
                  {c.role} · {c.alumni ? '往届成员' : '现任'}
                </b>
              )}
              {(c.skills || c.tags)?.map((t) => (
                <span key={t}>{t}</span>
              ))}
            </div>
            {c.summary &&
              !c.blocks?.some((b) => {
                const text =
                  b.type === 'rich-text' && b.content ? richText(b.content) : b.type === 'text' ? b.body : '';
                return text?.trim().startsWith(c.summary);
              }) && <p className="lead">{c.summary}</p>}
            {c.cover && <Picture m={c.cover} />}
          </>
        )}
        {c.kind === 'resource' && (
          <section className="piece stack">
            <strong>
              版本 {c.versionLabel} · {c.credit} · {c.license}
            </strong>
            {c.file && (
              <details>
                <summary>文件信息 · {c.file.size.toLocaleString()} 字节</summary>
                {c.file.mime} · SHA256: {c.file.sha256}
              </details>
            )}
            {!preview && (
              <a className="btn signal" href={c.download}>
                {c.externalHost ? '前往 ' + c.externalHost : '下载资料'}
                {c.externalHost ? <ArrowUpRight /> : <Download />}
              </a>
            )}
          </section>
        )}
        {c.seasons?.map((s) => (
          <section className="piece" key={s.season.id}>
            <h3>
              <a href={web(s.season.path)}>
                {s.season.title} · {s.group} / {s.role}
              </a>
            </h3>
            <p>{s.contribution}</p>
          </section>
        ))}
        {c.robots?.map((r, i) => (
          <section className="piece" key={i}>
            <h3>
              {r.title} · {r.version}
            </h3>
            <p>{r.description}</p>
            {r.image && <Picture m={r.image} />}
          </section>
        ))}
        {c.events?.map((e, i) => (
          <a className="row" key={i} href={e.source}>
            {e.date} · {e.title} · {e.level} · {e.result}
            <ArrowUpRight />
          </a>
        ))}
        <Blocks blocks={c.blocks?.slice(hero ? 1 : 0) || []} site={site} />
        {!!c.related?.length && (
          <section className="piece">
            <h2>相关阅读</h2>
            <Rows items={c.related} />
          </section>
        )}
        {!!c.highlights?.length && (
          <section className="piece">
            <h2>代表作品</h2>
            <Rows items={c.highlights} />
          </section>
        )}
      </div>
    </>
  );
}
export function Collection({ site, signed }: { site: Site; signed: boolean }) {
  const kind = path.slice(1),
    search = kind === 'search',
    res = kind === 'resources',
    members = kind === 'members',
    posts = kind === 'posts',
    team = res && query.has('team') && signed;
  const filters = new URLSearchParams(query);
  filters.delete('team');
  for (const [k, v] of [...filters]) if (!v) filters.delete(k);
  if (team) filters.set('visibility', 'team');
  const list = useApi<Page<Content>>(
    search && !query.get('q') ? null : (team ? '/team' : '') + path + '?' + filters,
  );
  const extra = useApi<Content>(res || members ? '/resolve?path=' + path : null).value;
  const seasons = useApi<Page<Content>>(
    !search && kind !== 'seasons' && site.features.seasons ? '/seasons?limit=50' : null,
  ).value;
  const select = (name: string, title: string, options?: [string, string][]) =>
    options?.length ? (
      <select aria-label={title} name={name} defaultValue={query.get(name) || ''}>
        <option value="">{title}</option>
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    ) : null;
  const facet = (key: string) => list.value?.facets?.[key]?.map((v): [string, string] => [v, v]);
  return (
    <>
      <Mast title={labels[kind]} subtitle={site.site?.title || labels.page} />
      <div className="wrap paper">
        {extra?.summary && <p className="lead">{extra.summary}</p>}
        {extra && <Blocks site={site} blocks={extra.blocks?.filter((b) => b.type !== kind) || []} />}
        {workspace && res && !signed && (
          <div className="row">
            <a className="btn ink" href="/manage">
              登录网站管理
            </a>
            <span>登录后可查看内部资料。</span>
          </div>
        )}
        {res && signed && (
          <div className="row">
            <a className={'btn ' + (!team ? 'ink' : 'outline')} href={web('/resources')}>
              公开资料
            </a>
            <a className={'btn ' + (team ? 'ink' : 'outline')} href={web('/resources?team=1')}>
              内部资料
            </a>
          </div>
        )}
        {search ? (
          <SearchBox />
        ) : (
          <form className="row filters">
            {team && <input type="hidden" name="team" value="1" />}
            {query.get('targetPageId') && (
              <input type="hidden" name="targetPageId" value={query.get('targetPageId')!} />
            )}
            <input
              name="q"
              type="search"
              maxLength={100}
              defaultValue={query.get('q') || ''}
              aria-label="关键词"
              placeholder={'搜索' + labels[kind]}
            />
            {select(
              'seasonId',
              '所有赛季',
              seasons?.items.map((s) => [s.id, s.title]),
            )}
            {posts &&
              select(
                'categoryId',
                '所有分类',
                site.categories.map((c) => [c.id, c.title]),
              )}
            {members && (
              <>
                {select('group', '所有组别', facet('groups'))}
                {select('skill', '所有技能', facet('skills'))}
                {select('status', '所有成员', [
                  ['active', '现任'],
                  ['alumni', '往届'],
                ])}
              </>
            )}
            {res && (
              <>
                {select('category', '所有分类', facet('categories'))}
                {select('tag', '所有标签', facet('tags'))}
                {select('sort', '默认排序', [
                  ['updated', '最近更新'],
                  ['title', '标题排序'],
                ])}
              </>
            )}
            <button className="btn ink">筛选</button>
            {query.size > Number(team) && <a href={web(path + (team ? '?team=1' : ''))}>重置</a>}
          </form>
        )}
        {list.value ? (
          <>
            {list.value.items.length ? <Rows items={list.value.items} /> : <p>没有符合条件的内容。</p>}
            <Pager {...list.value} />
          </>
        ) : (
          (!search || query.get('q')) && <Notice error={list.error} />
        )}
      </div>
    </>
  );
}
