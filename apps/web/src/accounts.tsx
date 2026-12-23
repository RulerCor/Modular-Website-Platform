import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Clipboard,
  History,
  KeyRound,
  Mail,
  RefreshCw,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { api, useApi, RequestError, workspace, type Account } from './api';
import { invitationPath } from './invitations';
import './theme.css';
import './accounts.css';

const portal = 'urn:ftc:portal';
const roleNames: Record<string, string> = {
  member: '成员',
  contributor: '投稿人（仅自己的文章）',
  editor: '内容编辑',
  publisher: '发布人',
  archivist: '档案员',
  admin: '管理员',
};
const states = { pending: '待复核', active: '已启用', disabled: '已停用' };
const scopes: Record<string, string> = {
  accounts: '账号',
  editorial: '内容',
  archive: '档案',
  emergency: '应急',
};
type Identity = { id: string; issuer: string };
type Me = Account & { termEnd: string | null; identities: (Identity & { created_at: string })[] };
type Person = Account & {
  state: keyof typeof states;
  version: number;
  created_at: string;
  term_end: string | null;
  identities: (Identity & { subject: string })[] | null;
};
type Roster = { items: Person[]; total: number };
type Invitation = {
  id: string;
  label: string;
  roles: string[];
  term_end: string | null;
  expires_at: string;
  claimed_at: string | null;
  claimed_by: string | null;
  confirmed_at: string | null;
  revoked: boolean;
  recovery_user: string | null;
  recovery_issuer: string | null;
};
type Ticket = { code: string; expiresAt: string };
type EventRow = {
  seq: number | string;
  occurred_at: string;
  actor_id: string | null;
  action: string;
  target: string;
  detail: Record<string, unknown>;
};
type Command = {
  title: string;
  fields: ReactNode;
  submit: string;
  danger?: boolean;
  execute: (data: FormData) => Promise<string | Ticket | void>;
};
type Action = Command | { invitation: Invitation };
type Tools = {
  canInvite: boolean;
  me: Me;
  revision: number;
  open: (action: Action) => void;
  audit: (id: string) => void;
};

const roleText = (roles: string[]) => roles.map((r) => roleNames[r] || r).join('、');
const isPortal = (user: Me | Person) => user.identities?.some((i) => i.issuer === portal);
const recoverable = (user: Person) => user.identities?.filter((i) => i.issuer !== portal) ?? [];
const issuer = (i: Identity) => (i.issuer === portal ? '门户账号' : i.issuer);
const expired = (value: string | null) => !!value && Date.parse(value) <= Date.now();
const time = (value: string) =>
  new Date(value).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
function localInput(value?: string | null) {
  if (!value) return '';
  const d = new Date(value);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function Term({ end }: { end: string | null }) {
  return end ? (
    <time dateTime={end} className={expired(end) ? 'acct-red' : ''}>
      {expired(end) ? '任期已满' : '任期至'} {time(end)}
    </time>
  ) : (
    <span>任期不限</span>
  );
}
function PortalNote() {
  return (
    <p className="acct-note">
      门户邀请的账号会自动关联。修改角色或停用这些账号，请前往 <a href="/manage">网站管理（/manage）</a>。
    </p>
  );
}
function Identities({ user }: { user: Person }) {
  return (
    <div className="acct-stack">
      <span>账号 ID　{user.id}</span>
      {user.identities?.map((i) => (
        <div key={i.id}>
          <strong>{issuer(i)}</strong>　{i.subject}
        </div>
      ))}
      {!user.identities?.length && <p>没有可用身份，请重新邀请。</p>}
    </div>
  );
}

function AccessFields({ user }: { user?: Person }) {
  const [roles, setRoles] = useState(user?.roles ?? ['member']);
  const [disabled, setDisabled] = useState(user?.state === 'disabled');
  const admin = user?.roles.includes('admin');
  return (
    <>
      {user && <Identities user={user} />}
      {user && user.state !== 'pending' && (
        <label>
          账号状态
          <select
            name="state"
            value={disabled ? 'disabled' : 'active'}
            onChange={(e) => setDisabled(e.target.value === 'disabled')}
          >
            <option value="active" disabled={!user.identities?.length}>
              启用
            </option>
            <option value="disabled">停用</option>
          </select>
        </label>
      )}
      <fieldset className="acct-roles">
        <legend>角色（至少一项）</legend>
        {Object.entries(roleNames).map(([key, label]) => (
          <label key={key}>
            <input
              type="checkbox"
              name="role"
              value={key}
              checked={roles.includes(key)}
              onChange={(e) => setRoles(e.target.checked ? [...roles, key] : roles.filter((r) => r !== key))}
            />
            {label}
          </label>
        ))}
      </fieldset>
      <label>
        任期结束（本地时间，留空表示不限）
        <input type="datetime-local" name="term" defaultValue={localInput(user?.term_end)} />
      </label>
      {user && (
        <>
          <Reason />
          {user.state !== 'pending' && (
            <p className="acct-note">
              保存后，该账号的所有会话都会结束。
              {(disabled || (admin && !roles.includes('admin'))) && '该账号发出且未确认的邀请也会撤回。'}
            </p>
          )}
          {admin && user.state === 'active' && disabled && (
            <label className="acct-check acct-red">
              <input type="checkbox" name="emergency" />
              紧急停权，允许仅剩一位有效管理员
            </label>
          )}
        </>
      )}
    </>
  );
}
function Reason() {
  return (
    <label>
      操作原因
      <textarea rows={2} required name="reason" maxLength={300} />
    </label>
  );
}
function required(data: FormData, name: string, message: string) {
  const value = String(data.get(name) ?? '').trim();
  if (!value) throw new Error(message);
  return value;
}
function accessData(data: FormData, user?: Person) {
  const roles = data.getAll('role').map(String);
  if (!roles.length) throw new Error('请至少选择一个角色。');
  const term = String(data.get('term') || '');
  // Preserve seconds and the original offset on role-only changes.
  const termEnd =
    user && term === localInput(user.term_end) ? user.term_end : term ? new Date(term).toISOString() : null;
  if (data.get('state') !== 'disabled' && expired(termEnd))
    throw new Error('启用账号的任期结束时间须在未来。');
  return { roles, termEnd };
}
function join(): Command {
  return {
    title: '邀请成员',
    submit: '生成邀请码',
    fields: (
      <>
        {workspace && (
          <p className="acct-note">
            这里发出的是<strong>工作区邀请</strong>，对方需用第三方账号授权。 如需用户名和密码，请在{' '}
            <a href="/manage">网站管理</a> 的「账号与邀请」中生成链接。
          </p>
        )}
        <label>
          成员姓名
          <input required name="label" maxLength={80} />
        </label>
        <AccessFields />
        <p>邀请码 72 小时内可用一次。对方登录后，管理员还需复核申请。</p>
      </>
    ),
    execute: async (data) =>
      api<Ticket>('/admin/invitations', {
        type: 'join',
        label: required(data, 'label', '请填写成员姓名。'),
        ...accessData(data),
      }),
  };
}
function edit(user: Person): Command {
  const pending = user.state === 'pending';
  return {
    title: (pending ? '复核申请' : '管理账号') + ' · ' + user.label,
    fields: <AccessFields user={user} />,
    submit: pending ? '通过并启用' : '保存变更',
    async execute(data) {
      const { roles, termEnd } = accessData(data, user);
      const state = data.get('state') || 'active';
      if (
        state === user.state &&
        termEnd === user.term_end &&
        roles.length === user.roles.length &&
        roles.every((r) => user.roles.includes(r))
      )
        throw new Error('账号设置没有变化。');
      await api(
        '/admin/accounts/' + user.id,
        {
          state,
          roles,
          termEnd,
          expectedVersion: user.version,
          emergency: data.has('emergency'),
          reason: required(data, 'reason', '请填写操作原因。'),
        },
        'PATCH',
      );
      return (
        user.label +
        (pending ? ' 已通过成员复核。' : state === 'disabled' ? ' 已停用。' : ' 的账号设置已更新。')
      );
    },
  };
}
function recovery(user: Person): Command {
  return {
    title: '恢复身份 · ' + user.label,
    submit: '生成恢复码',
    fields: (
      <>
        <Identities user={user} />
        <p>仅私发给本人。对方用新身份验证后，请在「邀请与恢复」中复核并选择要替换的旧身份。</p>
      </>
    ),
    execute: async () => api<Ticket>('/admin/invitations', { type: 'recovery', userId: user.id }),
  };
}
function revoke(i: Invitation): Command {
  return {
    title: '撤回邀请 · ' + i.label,
    submit: '确认撤回',
    danger: true,
    fields: (
      <p>
        {i.recovery_user
          ? '将取消本次恢复，保留原身份。'
          : i.claimed_by
            ? '将停用待复核账号并解除其登录身份。'
            : '邀请码将立即失效。'}
        撤回后无法恢复。
      </p>
    ),
    async execute() {
      await api('/admin/invitations/' + i.id, {}, 'DELETE');
      return '已撤回 ' + i.label + ' 的邀请。';
    },
  };
}
function publishing(frozen: boolean): Command {
  const title = frozen ? '暂停发布' : '恢复发布';
  return {
    title,
    submit: title,
    danger: true,
    fields: (
      <>
        <p>
          {frozen
            ? '暂停新内容发布和公开答复。已公开的内容保持可见，需要下线的内容请单独撤下。'
            : '请先核对待发布内容。恢复发布需要在最近 15 分钟内登录。'}
        </p>
        <label>
          操作原因
          <input name="reason" required maxLength={300} />
        </label>
      </>
    ),
    async execute(data) {
      await api('/admin/freeze', { frozen, reason: data.get('reason') }, 'PUT');
      return frozen ? '已暂停发布。' : '已恢复发布。';
    },
  };
}
function endSessions(user: Person): Command {
  return {
    title: '结束会话 · ' + user.label,
    submit: '结束所有会话',
    danger: true,
    fields: <p>此账号将在所有设备上退出，需要重新登录。角色和任期保持不变。</p>,
    async execute() {
      const { ended } = await api<{ ended: number }>(
        '/admin/accounts/' + user.id + '/sessions',
        {},
        'DELETE',
      );
      return user.label + ' 已结束 ' + ended + ' 个会话。';
    },
  };
}

// The paginated roster is the only admin endpoint that returns identity IDs.
async function review(i: Invitation, me: Me, signal: AbortSignal): Promise<Command> {
  const id = i.recovery_user || i.claimed_by;
  if (!id || id === me.id) throw new Error('请由另一位管理员复核。');
  const filter = i.recovery_user ? '' : '&state=pending';
  let user: Person | undefined;
  for (let page = 1; ; page++) {
    const { items, total } = await api<Roster>(
      '/admin/accounts?limit=50&page=' + page + filter,
      undefined,
      'GET',
      signal,
    );
    user = items.find((u) => u.id === id);
    if (user || !items.length || page * 50 >= total) break;
  }
  if (!user) throw new Error('未找到对应账号，请刷新邀请列表。');
  const options = recoverable(user);
  if (isPortal(user) && (!i.recovery_user || !options.length))
    throw new Error('门户账号请在 /manage 中处理。');
  if (!i.recovery_user) return edit(user);
  if (!options.length) throw new Error('没有可替换的旧身份，请重新邀请。');
  return {
    title: '确认恢复 · ' + user.label,
    submit: '替换身份',
    danger: true,
    fields: (
      <>
        <p>
          新身份来源　<strong>{i.recovery_issuer}</strong>
        </p>
        <fieldset className="acct-options">
          <legend>选择要替换的旧身份</legend>
          {options.map((old) => (
            <label className="acct-check" key={old.id}>
              <input required type="radio" name="old" value={old.id} />
              <span>
                {issuer(old)} · {old.subject}
              </span>
            </label>
          ))}
        </fieldset>
        <Reason />
        <p className="acct-note">
          请先线下核实本人。替换会使旧身份失效并结束所有会话，账号状态、任期和角色保持不变。
        </p>
      </>
    ),
    async execute(data) {
      await api('/admin/invitations/' + i.id + '/confirm-recovery', {
        replaceIdentityId: data.get('old'),
        reason: required(data, 'reason', '请填写复核原因。'),
      });
      return i.label + ' 的登录身份已替换。';
    },
  };
}

function Code({ ticket }: { ticket: Ticket }) {
  const link = workspace ? location.origin + invitationPath(ticket.code) : '';
  const [copying, setCopying] = useState(false);
  const [result, show] = useState({ text: link || ticket.code, message: '', manual: false });
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (result.manual) {
      field.current?.focus();
      field.current?.select();
    }
  }, [result]);
  async function copy(text: string) {
    if (copying) return;
    setCopying(true);
    const what = text === link ? '邀请链接' : '代码';
    try {
      await navigator.clipboard.writeText(text);
      show({ text, message: what + '已复制。', manual: false });
    } catch {
      show({ text, message: '请手动复制选中的' + what + '。', manual: true });
    } finally {
      setCopying(false);
    }
  }
  return (
    <div className="acct-stack">
      <p role="status">
        已生成，到期时间为 {time(ticket.expiresAt)}。仅显示这一次，请在关闭前复制并私发给本人。
      </p>
      <textarea
        aria-label={result.text === link ? '工作区邀请链接' : '一次性代码'}
        autoFocus
        ref={field}
        readOnly
        rows={2}
        value={result.text}
        spellCheck={false}
        onFocus={(e) => e.target.select()}
      />
      <div className="acct-line">
        {link && (
          <button className="acct-primary" disabled={copying} onClick={() => copy(link)}>
            <Clipboard size={18} aria-hidden />
            复制邀请链接
          </button>
        )}
        <button className={link ? '' : 'acct-primary'} disabled={copying} onClick={() => copy(ticket.code)}>
          <Clipboard size={18} />
          复制代码
        </button>
        <span role="status">{result.message}</span>
      </div>
    </div>
  );
}
function ActionDialog({ action, me, close }: { action: Action; me: Me; close: (message?: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [command, setCommand] = useState<Command | undefined>('title' in action ? action : undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [ticket, setTicket] = useState<Ticket>();
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    const controller = new AbortController();
    if ('invitation' in action) {
      review(action.invitation, me, controller.signal)
        .then((c) => {
          if (!controller.signal.aborted) setCommand(c);
        })
        .catch((e) => {
          if (!controller.signal.aborted) setError(e.message);
        });
    }
    return () => {
      controller.abort();
      element.close();
    };
  }, [action, me]);
  function dismiss(message?: string) {
    dialog.current?.close();
    close(message || (ticket ? '一次性代码已生成，可在「邀请与恢复」中查看进度。' : undefined));
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!command || busy) return;
    const data = new FormData(e.currentTarget);
    setBusy(true);
    setError('');
    try {
      const result = await command.execute(data);
      if (typeof result === 'string') dismiss(result);
      else if (result) {
        setTicket(result);
        setBusy(false);
      }
    } catch (err) {
      setError(
        err instanceof TypeError || (err instanceof RequestError && err.status >= 500)
          ? '未能确认操作结果，请关闭并刷新列表核对。'
          : (err as Error).message,
      );
      setBusy(false);
    }
  }
  const title = command?.title || '复核邀请';
  return (
    <dialog
      ref={dialog}
      className="acct-dialog"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) dismiss();
      }}
    >
      <div className="acct-between">
        <h2>{title}</h2>
        <button aria-label="关闭" disabled={busy} onClick={() => dismiss()}>
          <X size={22} />
        </button>
      </div>
      {ticket ? (
        <Code ticket={ticket} />
      ) : command ? (
        <form onSubmit={submit}>
          <fieldset className="acct-form" disabled={busy}>
            {command.fields}
            {error && <p role="alert">{error}</p>}
            <div className="acct-line">
              <button className={command.danger ? 'acct-danger' : 'acct-primary'}>
                {busy ? '正在提交…' : command.submit}
              </button>
              <button type="button" onClick={() => dismiss()}>
                取消
              </button>
            </div>
          </fieldset>
        </form>
      ) : error ? (
        <p role="alert">
          {error}
          {error.includes('/manage') && <a href="/manage">网站管理</a>}
        </p>
      ) : (
        <p role="status">正在核对登录身份…</p>
      )}
    </dialog>
  );
}

function Read<T>({ url, children }: { url: string; children: (value: T) => ReactNode }) {
  const { value, error } = useApi<T>(url);
  if (error)
    return (
      <p role="alert" className="acct-empty">
        {error.message}　<button onClick={() => location.reload()}>重新加载页面</button>
      </p>
    );
  return value ? (
    children(value)
  ) : (
    <p role="status" className="acct-empty">
      正在加载…
    </p>
  );
}
function Pager({ page, next, change }: { page: number; next: boolean; change: (n: number) => void }) {
  return page > 1 || next ? (
    <div className="acct-line acct-pages">
      <button disabled={page === 1} onClick={() => change(page - 1)}>
        <ChevronLeft size={18} />
        上一页
      </button>
      <span>第 {page} 页</span>
      <button disabled={!next} onClick={() => change(page + 1)}>
        下一页
        <ChevronRight size={18} />
      </button>
    </div>
  ) : null;
}
function Filters({
  labels,
  value,
  change,
}: {
  labels: Record<string, string>;
  value: string;
  change: (s: string) => void;
}) {
  return (
    <div className="acct-filters">
      {Object.entries(labels).map(([key, name]) => (
        <button key={key} aria-pressed={value === key} onClick={() => change(key)}>
          {name}
        </button>
      ))}
    </div>
  );
}
function People({ me, open, audit, revision, canInvite }: Tools) {
  const [state, setState] = useState('');
  const [page, setPage] = useState(1);
  const url = '/admin/accounts?page=' + page + '&limit=12' + (state ? '&state=' + state : '');
  return (
    <>
      <Filters
        labels={{ '': '全部', ...states }}
        value={state}
        change={(s) => {
          setState(s);
          setPage(1);
        }}
      />
      <Read<Roster> url={url} key={revision}>
        {({ items, total }) => (
          <>
            {items.some(isPortal) && <PortalNote />}
            <div className="acct-count">共 {total} 个账号</div>
            {items.map((u) => {
              const self = u.id === me.id,
                managed = isPortal(u),
                pending = u.state === 'pending';
              return (
                <article key={u.id} className="acct-record">
                  <div className="acct-grid">
                    <div className="acct-name">
                      <h3>{u.label}</h3>
                      {self && <strong>本人</strong>}
                    </div>
                    <span className={'acct-status acct-' + u.state}>{states[u.state]}</span>
                    <span>{roleText(u.roles)}</span>
                    <Term end={u.term_end} />
                    <div className="acct-line">
                      {managed ? (
                        <a href="/manage">
                          门户管理
                          <ArrowUpRight size={17} />
                        </a>
                      ) : self ? (
                        '当前账号'
                      ) : (
                        <button className={pending ? 'acct-primary' : ''} onClick={() => open(edit(u))}>
                          {pending ? '复核申请' : '管理账号'}
                        </button>
                      )}
                    </div>
                  </div>
                  <details>
                    <summary>登录身份与记录</summary>
                    <div className="acct-stack">
                      <Identities user={u} />
                      <span>
                        创建于 {time(u.created_at)} · 版本 {u.version}
                      </span>
                      <div className="acct-line">
                        <button onClick={() => audit(u.id)}>查看审计</button>
                        {canInvite && !self && !pending && recoverable(u).length > 0 && (
                          <button onClick={() => open(recovery(u))}>恢复身份</button>
                        )}
                        {!self && u.state === 'active' && (
                          <button className="acct-red" onClick={() => open(endSessions(u))}>
                            结束会话
                          </button>
                        )}
                      </div>
                    </div>
                  </details>
                </article>
              );
            })}
            {!items.length && <p className="acct-empty">没有符合条件的账号。</p>}
            <Pager page={page} change={setPage} next={page * 12 < total} />
          </>
        )}
      </Read>
    </>
  );
}
function invitationState(i: Invitation) {
  if (i.revoked) return '已撤回';
  if (i.confirmed_at) return '已确认';
  if (expired(i.expires_at) || (!i.claimed_at && expired(i.term_end))) return '已过期';
  return i.claimed_at ? '待复核' : '待领取';
}
function Invitations({ me, open, audit, revision }: Tools) {
  const [filter, setFilter] = useState('');
  return (
    <>
      <Filters
        labels={{ '': '全部', pending: '待复核', join: '成员邀请', recovery: '身份恢复' }}
        value={filter}
        change={setFilter}
      />
      <Read<{ items: Invitation[] }> key={revision} url="/admin/invitations">
        {({ items }) => {
          const shown = items.filter(
            (i) =>
              !filter ||
              (filter === 'pending'
                ? invitationState(i) === '待复核'
                : filter === 'recovery'
                  ? !!i.recovery_user
                  : !i.recovery_user),
          );
          return (
            <>
              <div className="acct-count">显示 {shown.length} 条 · 最近 200 条邀请</div>
              {shown.map((i) => {
                const state = invitationState(i);
                const reviewable = state === '待复核' && i.recovery_user !== me.id;
                return (
                  <article key={i.id} className="acct-record">
                    <div className="acct-grid">
                      <div className="acct-name">
                        <h3>{i.label}</h3>
                      </div>
                      <span
                        className={
                          'acct-status ' +
                          (state === '待复核' ? 'acct-pending' : state === '已确认' ? 'acct-active' : '')
                        }
                      >
                        {state}
                      </span>
                      <span>{i.recovery_user ? '身份恢复' : '加入 · ' + roleText(i.roles)}</span>
                      <span>到期 {time(i.expires_at)}</span>
                      <div className="acct-line">
                        {reviewable && (
                          <button className="acct-primary" onClick={() => open({ invitation: i })}>
                            {i.recovery_user ? '确认恢复' : '复核申请'}
                          </button>
                        )}
                        {!i.revoked && !i.confirmed_at && (
                          <button className="acct-red" onClick={() => open(revoke(i))}>
                            撤回
                          </button>
                        )}
                      </div>
                    </div>
                    <details>
                      <summary>邀请详情</summary>
                      <div className="acct-stack">
                        <span>邀请 ID　{i.id}</span>
                        {i.recovery_user ? (
                          <span>恢复账号　{i.recovery_user}</span>
                        ) : (
                          <Term end={i.term_end} />
                        )}
                        {i.recovery_issuer && <span>新身份来源　{i.recovery_issuer}</span>}
                        {i.claimed_at && <span>领取于 {time(i.claimed_at)}</span>}
                        {i.confirmed_at && <span>确认于 {time(i.confirmed_at)}</span>}
                        <div className="acct-line">
                          <button onClick={() => audit(i.id)}>邀请审计</button>
                          {(i.claimed_by || i.recovery_user) && (
                            <button onClick={() => audit((i.claimed_by || i.recovery_user)!)}>
                              账号审计
                            </button>
                          )}
                        </div>
                      </div>
                    </details>
                  </article>
                );
              })}
              {!shown.length && <p className="acct-empty">暂无符合条件的邀请。</p>}
            </>
          );
        }}
      </Read>
    </>
  );
}

const actions: Record<string, string> = {
  'account.login': '登录',
  'account.invited': '生成邀请',
  'account.invite_revoked': '撤回邀请',
  'account.join_requested': '申请加入',
  'account.changed': '变更账号',
  'account.sessions_ended': '结束会话',
  'account.bind': '绑定身份',
  'account.unlink': '解除绑定',
  'account.recovery_requested': '申请恢复',
  'account.recovered': '恢复身份',
  'emergency.freeze': '调整发布状态',
};
function Audit({ allowed, initial, revision }: { allowed: string[]; initial: string; revision: number }) {
  const [scope, setScope] = useState(allowed[0]);
  const [target, setTarget] = useState(initial);
  const [input, setInput] = useState(initial);
  const [page, setPage] = useState(1);
  const url =
    '/admin/audit?scope=' +
    scope +
    '&page=' +
    page +
    '&limit=20' +
    (target ? '&target=' + encodeURIComponent(target) : '');
  function filter(id: string) {
    setInput(id);
    setTarget(id);
    setPage(1);
  }
  return (
    <>
      <form
        className="acct-line acct-search"
        onSubmit={(e) => {
          e.preventDefault();
          filter(input.trim());
        }}
      >
        <select
          aria-label="审计范围"
          value={scope}
          onChange={(e) => {
            setScope(e.target.value);
            filter('');
          }}
        >
          {allowed.map((s) => (
            <option key={s} value={s}>
              {scopes[s]}
            </option>
          ))}
        </select>
        <input
          type="search"
          aria-label="目标 ID"
          placeholder="精确匹配目标 ID"
          value={input}
          maxLength={100}
          onChange={(e) => setInput(e.target.value)}
        />
        <button className="acct-ink">查询</button>
        {(input || target) && (
          <button type="button" onClick={() => filter('')}>
            清除
          </button>
        )}
      </form>
      <Read<{ items: EventRow[] }> key={revision} url={url}>
        {({ items }) => (
          <>
            {!items.length && <p className="acct-empty">没有更多审计记录。</p>}
            {items.map((row) => (
              <details className="acct-log" key={row.seq}>
                <summary>
                  <span>
                    #{row.seq}　<strong>{actions[row.action] || row.action}</strong>
                  </span>
                  <time dateTime={row.occurred_at}>{time(row.occurred_at)}</time>
                  <span>目标　{row.target}</span>
                </summary>
                <div className="acct-stack">
                  <span>操作人　{row.actor_id ?? '未记录账号'}</span>
                  <span>事件　{row.action}</span>
                  <AuditDetail detail={row.detail} />
                </div>
              </details>
            ))}
            <Pager page={page} change={setPage} next={items.length === 20} />
          </>
        )}
      </Read>
    </>
  );
}

function AuditDetail({ detail }: Pick<EventRow, 'detail'>) {
  const { reason, roles, state, emergency, ...extra } = detail;
  return (
    <>
      {typeof reason === 'string' && <span>原因　{reason}</span>}
      {Array.isArray(roles) && <span>角色　{roleText(roles)}</span>}
      {typeof state === 'string' && <span>状态　{states[state as keyof typeof states] ?? state}</span>}
      {typeof emergency === 'boolean' && <span>紧急停权　{emergency ? '是' : '否'}</span>}
      {Object.keys(extra).length > 0 && <pre>{JSON.stringify(extra, null, 2)}</pre>}
    </>
  );
}

type Provider = { id: string; label: string };
function bind(p: Provider): Command {
  return {
    title: '绑定身份',
    submit: '前往授权',
    fields: <p>将前往 {p.label} 授权。请使用本人尚未绑定的身份。</p>,
    async execute() {
      const { url } = await api<{ url: string }>('/auth/' + encodeURIComponent(p.id) + '/start', {
        bind: true,
      });
      location.assign(url);
    },
  };
}
function unlink(i: Me['identities'][number]): Command {
  return {
    title: '解除绑定',
    submit: '确认解绑',
    danger: true,
    fields: (
      <p>
        将移除 {time(i.created_at)} 绑定的 {issuer(i)} 身份。请先使用要保留的身份重新登录。
      </p>
    ),
    async execute() {
      await api('/auth/identities/' + i.id, {}, 'DELETE');
      return '已解除登录身份绑定。';
    },
  };
}
function Profile({ me, open, revision }: Tools) {
  return (
    <>
      <div className="acct-line acct-profile">
        <h3>{me.label}</h3>
        <span>{roleText(me.roles)}</span>
        <Term end={me.termEnd} />
      </div>
      {isPortal(me) && <PortalNote />}
      {me.identities.map((i) => (
        <article className="acct-record acct-between" key={i.id}>
          <div>
            <h3>{issuer(i)}</h3>
            <p>绑定于 {time(i.created_at)}</p>
          </div>
          {i.issuer === portal ? (
            <a href="/manage">
              管理门户身份
              <ArrowUpRight size={18} />
            </a>
          ) : me.identities.length > 1 ? (
            <button className="acct-red" onClick={() => open(unlink(i))}>
              解除绑定
            </button>
          ) : (
            <span>需保留至少一种登录方式</span>
          )}
        </article>
      ))}
      <div className="acct-stack acct-providers">
        <h3>绑定其他登录身份</h3>
        <Read<{ providers: Provider[] }> key={revision} url="/auth/providers">
          {({ providers }) =>
            providers.length ? (
              <div className="acct-line">
                {providers.map((p) => (
                  <button key={p.id} onClick={() => open(bind(p))}>
                    {p.label}
                    <ArrowUpRight size={17} />
                  </button>
                ))}
              </div>
            ) : (
              <p>当前未配置可绑定的登录方式。</p>
            )
          }
        </Read>
      </div>
    </>
  );
}

function Desk({
  me,
  profileMessage,
  refresh,
}: {
  me: Me;
  profileMessage?: string;
  refresh: (message: string) => void;
}) {
  const admin = me.roles.includes('admin');
  const publisher = me.roles.includes('publisher');
  const allowed = Object.keys(scopes).filter((s) =>
    s === 'accounts'
      ? admin
      : s === 'editorial'
        ? publisher
        : s === 'archive'
          ? me.roles.includes('archivist')
          : admin || publisher,
  );
  const tabs = [
    ...(admin
      ? [
          { name: '成员账号', icon: Users },
          { name: '邀请与恢复', icon: Mail },
        ]
      : []),
    ...(allowed.length ? [{ name: '审计记录', icon: History }] : []),
    { name: '我的身份', icon: KeyRound },
  ];
  const [view, setView] = useState(admin && profileMessage === undefined ? '成员账号' : '我的身份');
  const [target, setTarget] = useState('');
  const [action, setAction] = useState<Action>();
  const [message, setMessage] = useState(profileMessage ?? '');
  const [revision, setRevision] = useState(0);
  const result = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (message) result.current?.focus();
  }, [message, revision]);
  function show(name: string, id = '') {
    setView(name);
    setTarget(id);
    setMessage('');
  }
  const methods = useApi<{ demo: boolean; providers: Provider[] }>(admin ? '/auth/providers' : null);
  const canInvite = !!methods.value && !methods.value.demo && methods.value.providers.length > 0;
  const tools: Tools = { canInvite, me, open: setAction, revision, audit: (id) => show('审计记录', id) };
  function close(result?: string) {
    setAction(undefined);
    if (!result) return;
    if (view === '我的身份') {
      refresh(result);
      return;
    }
    setMessage(result);
    setRevision((v) => v + 1);
  }
  return (
    <>
      <div className="acct-between acct-top">
        <h1>{admin ? '账号管理' : '我的账号'}</h1>
        <div className="acct-line">
          <button
            aria-label="刷新"
            onClick={() => {
              if (view === '我的身份') refresh('');
              else {
                setRevision((v) => v + 1);
                setMessage('');
              }
            }}
          >
            <RefreshCw size={19} />
          </button>
          {admin && (
            <Read<{ frozen: boolean }> key={revision} url="/editor/workspace">
              {({ frozen }) => (
                <button onClick={() => setAction(publishing(!frozen))}>
                  {frozen ? '已暂停 · 恢复发布' : '暂停发布'}
                </button>
              )}
            </Read>
          )}
          {admin && canInvite && (
            <button className="acct-primary" onClick={() => setAction(join())}>
              <UserPlus size={20} />
              邀请成员
            </button>
          )}
        </div>
      </div>
      {admin && !canInvite && methods.value && (
        <p className="acct-note">
          {methods.value.demo
            ? '本机演示只提供临时账号。配置第三方登录后可邀请成员和恢复身份。'
            : '工作区邀请和身份恢复需要先配置第三方登录。'}
          {workspace && <a href="/manage">前往网站管理，邀请本地账号</a>}
        </p>
      )}
      {admin && methods.error && <p role="alert">无法读取登录方式。请重新加载页面后再邀请成员。</p>}
      {tabs.length > 1 && (
        <div className="acct-tabs" role="group" aria-label="账号管理栏目">
          {tabs.map(({ name, icon: Icon }) => (
            <button key={name} aria-pressed={view === name} onClick={() => show(name)}>
              <Icon size={19} />
              {name}
            </button>
          ))}
        </div>
      )}
      {message && (
        <div className="acct-line acct-success" role="status" tabIndex={-1} ref={result}>
          <Check size={20} />
          {message}
        </div>
      )}
      {view === '成员账号' && <People {...tools} />}
      {view === '邀请与恢复' && <Invitations {...tools} />}
      {view === '审计记录' && <Audit key={target} initial={target} allowed={allowed} revision={revision} />}
      {view === '我的身份' && <Profile {...tools} />}
      {action && <ActionDialog action={action} me={me} close={close} />}
    </>
  );
}
export default function Accounts() {
  const [profile, setProfile] = useState<{ version: number; message?: string }>({ version: 0 });
  return (
    <section className="acct">
      <Read<Me> key={profile.version} url="/auth/me">
        {(me) => (
          <Desk
            me={me}
            profileMessage={profile.message}
            refresh={(message) => setProfile({ version: profile.version + 1, message })}
          />
        )}
      </Read>
    </section>
  );
}
