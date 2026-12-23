import { ChannelsView } from './reusable';
import { DecisionLayer } from './decision';
import { lazy, Suspense, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { path, query, labels, useApi, web, workspace, type Site, type Account, type Content } from './api';
import { Header, Brand, Links, Notice, AccountPanel } from './shell';
import { Collection, Article } from './content';
import '@fontsource/barlow-condensed/latin-800.css';
import './theme.css';
import './frame.css';
const Studio = lazy(() => import('./studio'));
function LoginResult({ user }: { user?: Account }) {
  const failure = query.get('error');
  if (failure) {
    const messages = new Map([
      [
        'INVITATION_REQUIRED',
        workspace
          ? '这个身份还没有绑定网站账号。已有账号请先登录网站管理，再到「我的身份」绑定。新成员请联系管理员获取邀请。'
          : '这个身份尚未绑定。请使用原有账号登录后绑定，或联系管理员获取邀请。',
      ],
      ['LOGIN_CANCELLED', '已取消授权。需要时可以重新登录。'],
      ['IDENTITY_IN_USE', '这个身份已绑定，请使用原账号登录。'],
      ['AWAITING_APPROVAL', '加入申请正在等待管理员复核。'],
      [
        'INVITATION_INVALID',
        '工作区邀请有误、已过期、已撤回或已使用。已提交申请请等待复核，否则请联系管理员重发。',
      ],
      ['FLOW_EXPIRED', '登录请求已过期，请从本页重新开始。'],
      ['REAUTH_REQUIRED', '绑定前请先退出并重新登录网站账号。'],
    ]);
    return <p role="alert">{messages.get(failure) ?? '未完成身份验证，请重新登录或联系管理员。'}</p>;
  }
  const status = query.get('status');
  if (status === 'pending' || status === 'recovery_pending')
    return (
      <p role="status">
        {status === 'pending' ? '加入' : '身份恢复'}
        申请已提交。管理员复核通过后，用刚才的账号登录，无需再次输入邀请码。
      </p>
    );
  if (user && status === 'linked')
    return <p role="status">绑定完成。可在「我的身份」中查看已绑定的登录方式。</p>;
  return null;
}
function canOpen(user: Account, site: Site) {
  // Accounts also provides personal identity settings for non-admin users.
  if (path === '/accounts') return true;
  if (path === '/archive') return site.features.members && user.roles.includes('archivist');
  // Archivists edit public profiles via a document link from the private archive.
  return (
    user.roles.some((r) => r === 'publisher' || r === 'editor' || r === 'contributor') ||
    (!!query.get('id') && !query.has('media') && user.roles.includes('archivist'))
  );
}
function App() {
  const site = useApi<Site>('/site'),
    user = useApi<Account>('/auth/me');
  const collection = ['/members', '/posts', '/seasons', '/resources', '/search'].includes(path);
  const work = ['/studio', '/archive', '/accounts'].includes(path),
    auth = path === '/auth/complete',
    team = path === '/resources' && query.has('team'),
    checkingUser = !user.value && !user.error;
  const detail = useApi<Content>(
    collection || work || auth || (checkingUser && path.startsWith('/resources/'))
      ? null
      : (user.value && path.startsWith('/resources/') ? '/team' : '') +
          '/resolve?path=' +
          encodeURIComponent(path),
  );
  const c = detail.value;
  const emptyHome = path === '/' && detail.error?.status === 404;
  const account = auth || emptyHome || work || (team && !user.value);
  useEffect(() => {
    document.title = [
      path !== '/' && (c?.title || labels[path.slice(1)]),
      site.value?.site?.title || 'Modular Website Platform',
    ]
      .filter(Boolean)
      .join(' | ');
  }, [site.value, c]);
  if (!site.value || (path === '/' && !c && !detail.error) || (account && checkingUser))
    return site.error ? (
      <Notice error={site.error} />
    ) : (
      <div className="boot" role="status">
        <img src={web('/orbit.svg')} alt="正在加载" />
      </div>
    );
  const data = site.value;
  return (
    <>
      <Header site={data} user={user.value} home={path === '/' && c?.blocks?.[0]?.type === 'hero'} />
      <main>
        {account ? (
          <div className="wrap paper workspace-pane">
            <Suspense fallback={<Notice />}>
              {work && user.value && canOpen(user.value, data) ? (
                <Studio site={data} user={user.value} />
              ) : (
                <div className="stack work-profile">
                  <h1>
                    {emptyHome
                      ? workspace
                        ? '成员工作区'
                        : '首页尚未发布'
                      : team
                        ? '内部资料'
                        : labels[path.slice(1)]}
                  </h1>
                  {emptyHome &&
                    !workspace &&
                    (user.value?.roles.some((role) => role === 'editor' || role === 'publisher') ? (
                      <p>
                        进入「内容工作台」查看已有首页。首次建站时，选择「＋
                        页面」，将「页面位置」设为「首页」，保存草稿后交由发布员发布。
                      </p>
                    ) : (
                      <p>
                        稍后再来看看，或<a href={web('/posts')}>浏览已发布的文章</a>
                        。站点编辑可登录后管理首页。
                      </p>
                    ))}
                  {work && user.value && <p role="alert">当前账号无权访问此页面。</p>}
                  {user.error && user.error.status !== 401 && <p role="alert">{user.error.message}</p>}
                  {auth && <LoginResult user={user.value} />}
                  <AccountPanel site={data} user={user.value} />
                </div>
              )}
            </Suspense>
          </div>
        ) : path === '/resources' && checkingUser ? (
          <Notice />
        ) : collection ? (
          <Collection site={data} signed={!!user.value} />
        ) : c ? (
          <Article site={data} content={c} />
        ) : (
          <Notice error={detail.error} />
        )}
      </main>
      <footer>
        <div className="wrap">
          <div className="split">
            <Brand site={data} />
            <div className="row">
              <Links links={data.navigation.footer} />
              {data.site?.contact && !data.site.contact.endsWith('@example.org') && (
                <a href={'mailto:' + data.site.contact}>联系我们</a>
              )}
            </div>
          </div>
          <p>{data.site?.summary}</p>
          <ChannelsView channels={data.site?.channels?.filter((channel) => channel.footer) || []} />
        </div>
      </footer>
    </>
  );
}
window.addEventListener('pageshow', (e) => {
  if (e.persisted) location.reload();
});
createRoot(document.getElementById('root')!).render(
  <DecisionLayer>
    <App />
  </DecisionLayer>,
);
