import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  LogOut,
  Menu as MenuIcon,
  Search,
  UserRound,
  X,
} from 'lucide-react';
import {
  api,
  labels,
  path,
  query,
  useApi,
  web,
  workspace,
  type Site,
  type Menu,
  type Account,
  type LoginMethods,
  type Link,
  type RequestError,
} from './api';
import { invitationHint, invitationPath, mayBeWebsitePrefix, parseInvitation } from './invitations';
import { InvitationField } from './InvitationField';
export function Notice({ error }: { error?: RequestError }) {
  return (
    <section className="wrap notice" role="status">
      {!error ? (
        '正在加载…'
      ) : (
        <>
          <h2>{error.status === 404 ? '内容不存在或已停止公开' : error.message}</h2>
          <div className="row">
            <a className="btn" href="/">
              {workspace ? '返回官网' : '返回首页'}
            </a>
            <button className="btn ink" onClick={() => location.reload()}>
              重新加载
            </button>
          </div>
        </>
      )}
    </section>
  );
}
export function Target({
  link,
  children,
  className,
}: {
  link: Link;
  children?: ReactNode;
  className?: string;
}) {
  return link.href ? (
    <a
      className={className}
      aria-current={
        link.href === path || (link.href !== '/' && path.startsWith(link.href + '/')) ? 'page' : undefined
      }
      href={web(link.href)}
    >
      {children || link.label}
    </a>
  ) : (
    <span>
      {link.label} · {link.closedText}
    </span>
  );
}
export function Links({ links }: { links: Menu[] }) {
  return links.map((m, i) => (
    <div key={i} className="navitem">
      {m.target && <Target link={{ ...m.target, label: m.label }} />}
      {!!m.children.length && (
        <details>
          <summary aria-label={m.label + '子菜单'}>
            {!m.target && m.label}
            <ChevronDown size={18} />
          </summary>
          <div>
            {m.children.map((l, j) => (
              <Target key={j} link={l} />
            ))}
          </div>
        </details>
      )}
    </div>
  ));
}
export function Brand({ site }: { site: Site }) {
  const label = site.site?.teamNumber || site.site?.title || (workspace ? 'Workspace' : 'Home');
  return (
    <a
      className="brand"
      data-long={label.length > 5 || undefined}
      aria-label={workspace ? '工作区首页' : '返回首页'}
      href={web('/')}
    >
      <img src={site.site?.logo?.url || web('/orbit.svg')} alt="" />
      <span>{label}</span>
    </a>
  );
}
export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const backdrop = useRef(false);
  useLayoutEffect(() => {
    const d = ref.current!;
    const source = document.activeElement;
    d.showModal();
    return () => {
      d.close();
      if (source instanceof HTMLElement && source.isConnected) source.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      aria-label={title}
      ref={ref}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onPointerDown={(event) => {
        backdrop.current = event.target === ref.current;
      }}
      onClick={(e) => {
        if (backdrop.current && e.target === ref.current) close();
        backdrop.current = false;
      }}
    >
      <div className="modal stack">
        <div className="split">
          <h2>{title}</h2>
          <button type="button" className="icon" aria-label="关闭" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
export function AccountPanel({ user, site }: { user?: Account; site: Site }) {
  const { value, error } = useApi<LoginMethods>('/auth/providers');
  const [msg, set] = useState(''),
    [busy, wait] = useState(false),
    [accepting, accept] = useState(false),
    [invite, code] = useState('');
  const invitation = parseInvitation(invite);
  const usingInvite = !user && accepting;
  const toWebsite = usingInvite && invitation.kind === 'website';
  const blocked = usingInvite && invitation.kind !== 'workspace';
  const summary = toWebsite
    ? '网站邀请'
    : invitation.kind === 'workspace' && !mayBeWebsitePrefix(invite)
      ? '工作区邀请'
      : '';
  async function act(kind: string, id?: string) {
    if (busy || (kind === 'login' && blocked)) return;
    wait(true);
    set('');
    try {
      if (kind === 'logout') {
        await api('/auth/logout', {});
        location.replace('/');
      } else if (!workspace && kind === 'demo') {
        await api('/auth/demo', { as: id });
        location.reload();
      } else {
        const r = await api<{ url: string }>(`/auth/${id}/start`, {
          bind: !!user,
          invitation: usingInvite ? invitation.code : undefined,
        });
        location.assign(r.url);
      }
    } catch (e) {
      set((e as Error).message);
      wait(false);
    }
  }
  return (
    <>
      {workspace && !user && (
        <a className="btn ink" href="/manage">
          登录网站管理 <ArrowRight />
        </a>
      )}
      {user && (
        <>
          <strong>{user.label}</strong>
          {user.roles.some((x) => ['publisher', 'editor', 'contributor'].includes(x)) && (
            <a className="btn ink" href={web('/studio')}>
              内容工作台 <ArrowRight />
            </a>
          )}
          {site.features.members && user.roles.includes('archivist') && (
            <a className="btn ink" href={web('/archive')}>
              成员档案 <ArrowRight />
            </a>
          )}
          <a className="btn ink" href={web('/accounts')}>
            {user.roles.includes('admin') ? '账号管理' : '我的身份'} <ArrowRight />
          </a>
          {site.features.resources && (
            <a className="btn outline" href={web('/resources?team=1')}>
              内部资料
            </a>
          )}
        </>
      )}
      {!value ? (
        error ? (
          <p role="alert">{error.message}</p>
        ) : (
          <p role="status">正在加载登录方式…</p>
        )
      ) : !workspace && value.demo ? (
        <>
          {!user && (
            <>
              <p>本机演示使用临时账号，重启后清空。请勿录入真实成员资料。</p>
              {Object.entries({ owner: '管理者', editor: '编辑', member: '成员', archivist: '档案员' }).map(
                ([key, name]) => (
                  <button className="btn ink" disabled={busy} key={key} onClick={() => act('demo', key)}>
                    {name}演示 <ArrowRight />
                  </button>
                ),
              )}
            </>
          )}
        </>
      ) : (
        <>
          {!user && value.providers.length > 0 && (
            <details
              className="provider-invite"
              onToggle={(e) => {
                accept(e.currentTarget.open);
                set('');
                if (!e.currentTarget.open) code('');
              }}
            >
              <summary>使用工作区邀请码</summary>
              <InvitationField
                summary={summary}
                busy={busy}
                value={invite}
                edit={(value) => {
                  code(value);
                  set('');
                }}
              />
              <div role="status">
                {toWebsite ? (
                  workspace ? (
                    <a href={invitationPath(invitation.code)}>继续注册网站账号 →</a>
                  ) : (
                    '这是网站邀请，请在发出邀请的官网注册。'
                  )
                ) : invitation.kind === 'workspace' ? (
                  <p>{!summary && '网站邀请码请继续输入至 64 位。'}工作区邀请需本人授权，再由管理员复核。</p>
                ) : invitation.kind === 'incomplete' ? (
                  <p>{invitationHint}</p>
                ) : (
                  workspace && <a href={invitationPath('')}>使用网站邀请注册 →</a>
                )}
              </div>
            </details>
          )}
          {!toWebsite &&
            value.providers.map((p) => (
              <button
                key={p.id}
                className="btn ink"
                disabled={busy || blocked}
                onClick={() => act('login', p.id)}
              >
                {user ? '绑定' : '使用'} {p.label}
                {!user && (usingInvite ? ' 继续' : ' 登录')}
              </button>
            ))}
          {!workspace && !user && !value.providers.length && <p>尚未配置登录服务。</p>}
        </>
      )}
      {user && (
        <button className="btn" disabled={busy} onClick={() => act('logout')}>
          退出登录 <LogOut size={18} />
        </button>
      )}
      {msg && <p role="alert">{msg}</p>}
    </>
  );
}
export function SearchBox() {
  return (
    <form action={web('/search')} className="row search">
      <input
        type="search"
        name="q"
        placeholder="输入关键词搜索站内内容"
        aria-label="关键词"
        defaultValue={query.get('q') || ''}
        required
        maxLength={100}
      />
      <button className="btn" aria-label="提交搜索">
        <Search />
      </button>
    </form>
  );
}
export function Header({ site, user, home }: { site: Site; user?: Account; home: boolean }) {
  const [panel, open] = useState('');
  const menus =
    site.navigation.header.length || !workspace
      ? site.navigation.header
      : ['posts', 'members', 'seasons', 'resources']
          .filter((key) => key === 'posts' || site.features[key])
          .map((key) => ({
            label: labels[key],
            target: { label: labels[key], href: '/' + key },
            children: [],
          }));
  const navigation = (
    <>
      {workspace && (
        <div className="navitem">
          <a href="/">返回官网</a>
        </div>
      )}
      <Links links={menus} />
    </>
  );
  return (
    <>
      <header className={home ? 'over' : ''}>
        <div
          className={
            'top ' +
            (menus.length > (workspace ? 5 : 6) ||
            menus.reduce((n, m) => n + m.label.length + (m.children.length ? 2 : 0), workspace ? 4 : 0) > 24
              ? 'compact'
              : '')
          }
        >
          <Brand site={site} />
          <nav>{navigation}</nav>
          <div className="tools">
            <button className="icon" aria-label="搜索" onClick={() => open('站内搜索')}>
              <Search size={22} />
            </button>
            <button
              className="account"
              aria-label={user ? '我的账号' : '成员登录'}
              onClick={() => open(user ? '我的账号' : '成员登录')}
            >
              <UserRound size={19} />
              <span>{user ? '我的账号' : '成员登录'}</span>
            </button>
            <button className="icon hamburger" aria-label="导航" onClick={() => open('导航')}>
              <MenuIcon />
            </button>
          </div>
        </div>
      </header>
      {panel && (
        <Modal title={panel} close={() => open('')}>
          {panel === '导航' ? (
            navigation
          ) : panel === '站内搜索' ? (
            <SearchBox />
          ) : (
            <AccountPanel site={site} user={user} />
          )}
        </Modal>
      )}
    </>
  );
}
export function Pager({ page, pages }: { page: number; pages: number }) {
  function url(i: number) {
    const params = new URLSearchParams(query);
    params.set('page', String(i));
    return '?' + params;
  }
  return pages > 1 ? (
    <div className="pager row">
      {page > 1 && (
        <a className="icon" aria-label="上一页" href={url(page - 1)}>
          <ArrowLeft />
        </a>
      )}
      {page} / {pages}
      {page < pages && (
        <a className="icon" aria-label="下一页" href={url(page + 1)}>
          <ArrowRight />
        </a>
      )}
    </div>
  ) : null;
}
