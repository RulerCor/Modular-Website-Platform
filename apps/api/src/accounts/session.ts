import { randomUUID } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { validateGitHubBootstrap } from '../core/config.js';
import type { Tx } from '../core/db.js';
import {
  audit,
  digest,
  permit,
  requireThat,
  token,
  type Role,
  type Context,
  type Actor,
} from '../core/shared.js';
import { githubIssuer } from './providers.js';

export const sessionName = 'team_session';
export const guardName = 'team_auth_flow';
export const demoRoles: Record<string, Role[]> = {
  owner: ['admin', 'publisher', 'archivist'],
  backup: ['admin'],
  editor: ['editor'],
  publisher: ['publisher'],
  archivist: ['archivist'],
  member: ['member'],
};
export const cookieOpts = (ctx: Context) => ({
  path: '/',
  sameSite: 'lax' as const,
  httpOnly: true,
  secure: ctx.config.apiOrigin.startsWith('https:'),
});
export async function initializeAccounts(ctx: Context) {
  const conf = ctx.config;
  const githubOnly = conf.deploymentIdentityPolicy === 'github-only';
  if (githubOnly) {
    const github = ctx.providers.get('github');
    if (
      conf.portalDatabase ||
      conf.mode === 'demo' ||
      conf.mode === 'test' ||
      ctx.providers.size !== 1 ||
      github?.id !== 'github' ||
      github.issuer !== githubIssuer
    )
      throw new Error('github-only 仅支持 GitHub 登录，不允许使用其他身份来源');
  }
  await ctx.db.bindEnvironment(conf.mode);
  await ctx.db.write(async (tx) => {
    if (await tx.one('SELECT 1 FROM site_control WHERE quarantined'))
      throw new Error('灾备尚未核验，请离线核对并完成接管');
    if (await tx.one('SELECT 1 FROM users LIMIT 1')) return;
    if (conf.mode === 'demo' || conf.mode === 'test') {
      for (const [key, roles] of Object.entries(demoRoles)) {
        await addAccount(tx, key, roles, null, 'demo', key, true);
      }
      return;
    }
    if (conf.portalDatabase && !conf.owners.length) return;
    if (githubOnly) validateGitHubBootstrap(conf.owners);
    else if (conf.owners.length < 2 || new Set(conf.owners.map((a) => a.provider)).size < 2)
      throw new Error('新站初始化需要两位独立登录来源的管理员，详见 BOOTSTRAP_ADMINS。试用请执行 pnpm dev');
    for (const owner of conf.owners) {
      const p = ctx.providers.get(owner.provider);
      if (!p) throw new Error('初始管理员的身份来源未配置');
      await addAccount(
        tx,
        owner.label,
        ['admin', 'publisher', 'archivist'],
        null,
        p.issuer,
        owner.subject,
        true,
      );
    }
  });
}
export async function addAccount(
  tx: Tx,
  label: string,
  roles: Role[],
  termEnd: Date | null,
  issuer: string,
  subject: string,
  active = false,
) {
  const id = randomUUID();
  await tx.query('INSERT INTO users(id,label,roles,term_end,state) VALUES($1,$2,$3,$4,$5)', [
    id,
    label,
    JSON.stringify(roles),
    termEnd,
    active ? 'active' : 'pending',
  ]);
  await addIdentity(tx, id, issuer, subject);
  return id;
}
export async function addIdentity(tx: Tx, uid: string, issuer: string, subject: string) {
  await tx.query('INSERT INTO identities(id,user_id,issuer,subject) VALUES($1,$2,$3,$4)', [
    randomUUID(),
    uid,
    issuer,
    subject,
  ]);
}
export async function createSession(tx: Tx, ctx: Context, userId: string, identityId: string) {
  const cookie = token(),
    now = ctx.now();
  const expiresAt = new Date(now.getTime() + 12 * 3600000);
  await tx.query('DELETE FROM sessions WHERE expires_at<=$1', [now]);
  await tx.query(
    'INSERT INTO sessions(digest,user_id,identity_id,created_at,expires_at) VALUES($1,$2,$3,$4,$5)',
    [digest(cookie), userId, identityId, now, expiresAt],
  );
  await audit(tx, ctx, userId, 'account.login', userId);
  return cookie;
}
export function setSession(reply: FastifyReply, ctx: Context, value: string) {
  reply.setCookie(sessionName, value, { ...cookieOpts(ctx), maxAge: 12 * 3600 });
}
export async function actorFor(tx: Tx, ctx: Context, cookie?: string) {
  if (!cookie) return;
  return tx.one<Actor>(
    `SELECT u.id,u.label,u.roles,u.term_end,s.identity_id,s.created_at AS authenticated_at
    FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.digest=$1 AND s.expires_at>$2 AND u.state='active'
    AND (u.term_end IS NULL OR u.term_end>$2)
    AND ($3::text IS NULL OR EXISTS (SELECT 1 FROM identities i WHERE i.id=s.identity_id AND i.issuer=$3))`,
    [digest(cookie), ctx.now(), ctx.config.deploymentIdentityPolicy === 'github-only' ? githubIssuer : null],
  );
}
export async function authenticated(tx: Tx, ctx: Context, cookie?: string) {
  const actor = await actorFor(tx, ctx, cookie);
  requireThat(actor, 401, 'LOGIN_REQUIRED', '请重新登录，或向管理员确认任期');
  return actor;
}
export function fresh(ctx: Context, actor: Actor) {
  requireThat(
    ctx.now().getTime() - actor.authenticated_at.getTime() < 15 * 60000,
    403,
    'REAUTH_REQUIRED',
    '敏感操作前请重新登录',
  );
}
export function access<T>(
  ctx: Context,
  req: FastifyRequest,
  roles: Role[],
  fn: (tx: Tx, actor: Actor) => Promise<T>,
) {
  const run = async (tx: Tx) => {
    const actor = await authenticated(tx, ctx, req.cookies[sessionName]);
    permit(actor, ...roles);
    return fn(tx, actor);
  };
  return ['GET', 'HEAD'].includes(req.method) ? ctx.db.read(run) : ctx.db.write(run);
}
