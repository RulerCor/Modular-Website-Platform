import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  audit,
  authDoc,
  digest,
  expectVersion,
  found,
  idParam,
  iso,
  pagination,
  permit,
  reason,
  requireThat,
  roles,
  token,
  uuid,
  version,
  type Actor,
  type Api,
  type Context,
  type Role,
} from '../core/shared.js';
import type { Tx } from '../core/db.js';
import { recordDenial } from '../core/revocation.js';
import { access, fresh } from './session.js';
import { githubIssuer } from './providers.js';

const invitation = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('join'),
    label: z.string().trim().min(1).max(80),
    roles,
    termEnd: iso.nullable(),
  }),
  z.strictObject({ type: z.literal('recovery'), userId: uuid }),
]);
const update = z.strictObject({
  expectedVersion: version,
  state: z.enum(['active', 'disabled']),
  roles,
  termEnd: iso.nullable(),
  emergency: z.boolean().default(false),
  reason,
});
const accountColumns = 'id,label,roles,state,term_end,version,created_at';
const admin = { tags: ['人员与站点管理'], security: authDoc };
function ensureTerm(end: string | null, ctx: Context) {
  requireThat(end === null || new Date(end) > ctx.now(), 422, 'TERM_ENDED', '任期结束时间应在未来');
}
async function invite(tx: Tx, ctx: Context, a: Actor, body: z.infer<typeof invitation>) {
  fresh(ctx, a);
  let label: string;
  if (body.type === 'recovery') {
    requireThat(body.userId !== a.id, 403, 'SELF_CHANGE', '请由其他管理员处理');
    label = found(
      await tx.one<{ label: string }>('SELECT label FROM users WHERE id=$1', [body.userId]),
    ).label;
  } else {
    ensureTerm(body.termEnd, ctx);
    label = body.label;
  }
  const code = token(),
    id = randomUUID(),
    expiresAt = new Date(ctx.now().getTime() + 72 * 3600000);
  await tx.query(
    `INSERT INTO invitations(id,digest,label,roles,term_end,expires_at,issuer_id,recovery_user) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      id,
      digest(code),
      label,
      JSON.stringify(body.type === 'join' ? body.roles : []),
      body.type === 'join' ? body.termEnd : null,
      expiresAt,
      a.id,
      body.type === 'recovery' ? body.userId : null,
    ],
  );
  await audit(tx, ctx, a.id, 'account.invited', id, { type: body.type });
  return { id, code, expiresAt };
}
export function adminRoutes(api: Api, ctx: Context) {
  const requiredIssuer = ctx.config.deploymentIdentityPolicy === 'github-only' ? githubIssuer : null;
  api.post(
    '/admin/invitations',
    { schema: { ...admin, summary: '生成 72 小时单次邀请或身份恢复码', body: invitation } },
    (req) => access(ctx, req, ['admin'], (tx, a) => invite(tx, ctx, a, req.body)),
  );
  api.get('/admin/invitations', { schema: { ...admin, summary: '邀请及待确认的身份恢复请求' } }, (req) =>
    access(ctx, req, ['admin'], async (tx) => ({
      items:
        await tx.query(`SELECT id,label,roles,term_end,expires_at,revoked,claimed_by,claimed_at,confirmed_at,recovery_user,recovery_issuer
     FROM invitations ORDER BY expires_at DESC LIMIT 200`),
    })),
  );
  api.delete(
    '/admin/invitations/:id',
    { schema: { ...admin, summary: '取消未确认的邀请', params: idParam } },
    (req) =>
      access(ctx, req, ['admin'], async (tx, a) => {
        const invite = found(
          await tx.one<{ claimed_by: string | null }>(
            'UPDATE invitations SET revoked=true,recovery_subject=NULL WHERE id=$1 AND confirmed_at IS NULL RETURNING claimed_by',
            [req.params.id],
          ),
        );
        // A pending claimant never had a valid session. Release that identity for a new verified invitation.
        if (invite.claimed_by) {
          const pending = await tx.one(
            "UPDATE users SET state='disabled',version=version+1 WHERE id=$1 AND state='pending' RETURNING id",
            [invite.claimed_by],
          );
          if (pending) await tx.query('DELETE FROM identities WHERE user_id=$1', [invite.claimed_by]);
        }
        await recordDenial(ctx, tx, a.id, 'invite', req.params.id);
        await audit(tx, ctx, a.id, 'account.invite_revoked', req.params.id);
        return { revoked: true };
      }),
  );
  api.post(
    '/admin/invitations/:id/confirm-recovery',
    {
      schema: {
        ...admin,
        summary: '线下复核并确认更换失效身份，不修改任期',
        params: idParam,
        body: z.strictObject({ replaceIdentityId: uuid, reason }),
      },
    },
    (req) =>
      access(ctx, req, ['admin'], async (tx, a) => {
        fresh(ctx, a);
        const i = found(
          await tx.one<{ recovery_user: string; recovery_issuer: string; recovery_subject: string }>(
            `SELECT * FROM invitations WHERE id=$1 AND NOT revoked
      AND confirmed_at IS NULL AND expires_at>$2 AND claimed_at IS NOT NULL AND recovery_user IS NOT NULL`,
            [req.params.id, ctx.now()],
          ),
        );
        requireThat(i.recovery_user !== a.id, 403, 'SELF_CHANGE', '请由另一管理员操作');
        requireThat(
          !requiredIssuer || i.recovery_issuer === requiredIssuer,
          409,
          'NO_IDENTITY',
          '该恢复申请使用了不再可用的登录方式，请重新邀请',
        );
        const old = req.body.replaceIdentityId;
        requireThat(
          !(await tx.one("SELECT 1 FROM identities WHERE id=$1 AND issuer='urn:ftc:portal'", [old])),
          403,
          'PORTAL_IDENTITY',
          '门户账号请在网站管理中处理',
        );
        found(
          await tx.one('DELETE FROM identities WHERE user_id=$1 AND id=$2 RETURNING id', [
            i.recovery_user,
            old,
          ]),
        );
        await tx.query('INSERT INTO identities(id,user_id,issuer,subject) VALUES($1,$2,$3,$4)', [
          randomUUID(),
          i.recovery_user,
          i.recovery_issuer,
          i.recovery_subject,
        ]);
        await tx.query('DELETE FROM sessions WHERE user_id=$1', [i.recovery_user]);
        await tx.query('UPDATE invitations SET confirmed_at=$1,recovery_subject=NULL WHERE id=$2', [
          ctx.now(),
          req.params.id,
        ]);
        await recordDenial(ctx, tx, a.id, 'identity', old);
        await audit(tx, ctx, a.id, 'account.recovered', i.recovery_user, { reason: req.body.reason });
        return { updated: true };
      }),
  );
  api.get(
    '/admin/accounts',
    {
      schema: {
        ...admin,
        summary: '账号、任期和待复核成员',
        querystring: z.strictObject({
          ...pagination,
          state: z.enum(['active', 'disabled', 'pending']).optional(),
        }),
      },
    },
    (req) =>
      access(ctx, req, ['admin'], async (tx) => {
        const { page, limit, state } = req.query;
        const args = [state ?? null];
        const { count } = await tx.required<{ count: number }>(
          'SELECT COUNT(*)::int AS count FROM users WHERE ($1::text IS NULL OR state=$1)',
          args,
        );
        const items = await tx.query(
          `SELECT ${accountColumns},(SELECT jsonb_agg(jsonb_build_object('id',i.id,'issuer',i.issuer,'subject',i.subject))
        FROM identities i WHERE i.user_id=users.id) identities FROM users WHERE ($1::text IS NULL OR state=$1) ORDER BY created_at DESC,id LIMIT $2 OFFSET $3`,
          [...args, limit, (page - 1) * limit],
        );
        return { items, page, limit, total: count };
      }),
  );
  api.patch(
    '/admin/accounts/:id',
    { schema: { ...admin, summary: '复核申请、调整任期与角色、停权', params: idParam, body: update } },
    (req) =>
      access(ctx, req, ['admin'], async (tx, a) => {
        fresh(ctx, a);
        const { id } = req.params;
        const { expectedVersion, roles: next, state, termEnd, emergency, reason: why } = req.body;
        requireThat(id !== a.id, 403, 'SELF_CHANGE', '不能修改自己的权限或任期');
        const current = found(
          await tx.one<{ version: number; state: string; roles: Role[] }>('SELECT * FROM users WHERE id=$1', [
            id,
          ]),
        );
        expectVersion(current.version, expectedVersion);
        requireThat(
          !(await tx.one("SELECT 1 FROM identities WHERE user_id=$1 AND issuer='urn:ftc:portal'", [id])),
          403,
          'PORTAL_IDENTITY',
          '请在网站管理中调整门户账号权限',
        );
        if (state === 'active') {
          ensureTerm(termEnd, ctx);
          requireThat(
            await tx.one('SELECT 1 FROM identities WHERE user_id=$1 AND ($2::text IS NULL OR issuer=$2)', [
              id,
              requiredIssuer,
            ]),
            409,
            'NO_IDENTITY',
            '此账号无可用身份，请重新邀请',
          );
        }
        if (current.state === 'pending' && state === 'active') {
          const invite = await tx.one(
            `UPDATE invitations i SET confirmed_at=$1 FROM users issuer WHERE i.issuer_id=issuer.id AND i.claimed_by=$2
        AND i.expires_at>$1 AND NOT i.revoked AND i.confirmed_at IS NULL AND issuer.state='active' AND issuer.roles ? 'admin'
        AND (issuer.term_end IS NULL OR issuer.term_end>$1) RETURNING i.id`,
            [ctx.now(), id],
          );
          requireThat(invite, 409, 'INVITATION_INVALID', '邀请已过期或已撤回，请取消后重新邀请');
        }
        const row = await tx.required(
          `UPDATE users SET state=$1,roles=$2,term_end=$3,version=version+1 WHERE id=$4 RETURNING ${accountColumns}`,
          [state, JSON.stringify(next), termEnd, id],
        );
        if (current.roles.includes('admin') && current.state === 'active') {
          const { count } = await tx.required<{ count: number }>(
            `SELECT COUNT(*)::int count FROM users u WHERE state='active' AND roles ? 'admin'
            AND (term_end IS NULL OR term_end>$1)
            AND ($2::text IS NULL OR EXISTS (SELECT 1 FROM identities i WHERE i.user_id=u.id AND i.issuer=$2))`,
            [ctx.now(), requiredIssuer],
          );
          requireThat(
            count >= 2 || (emergency && state === 'disabled' && count === 1),
            409,
            'TWO_ADMINS',
            '交接前请先补齐两位有效管理员',
          );
        }
        await tx.query('DELETE FROM sessions WHERE user_id=$1', [id]);
        if (state === 'disabled' || (current.roles.includes('admin') && !next.includes('admin')))
          await tx.query('UPDATE invitations SET revoked=true WHERE issuer_id=$1 AND confirmed_at IS NULL', [
            id,
          ]);
        if (current.state === 'active') await recordDenial(ctx, tx, a.id, 'account', id);
        await audit(tx, ctx, a.id, 'account.changed', id, { roles: next, state, reason: why, emergency });
        return row;
      }),
  );
  api.delete(
    '/admin/accounts/:id/sessions',
    { schema: { ...admin, summary: '注销某用户的全部会话', params: idParam } },
    (req) =>
      access(ctx, req, ['admin'], async (tx, a) => {
        const rows = await tx.query('DELETE FROM sessions WHERE user_id=$1 RETURNING user_id', [
          req.params.id,
        ]);
        await audit(tx, ctx, a.id, 'account.sessions_ended', req.params.id);
        return { ended: rows.length };
      }),
  );
  api.put(
    '/admin/freeze',
    {
      schema: {
        ...admin,
        summary: '暂停或恢复全站对外发布',
        body: z.strictObject({ frozen: z.boolean(), reason }),
      },
    },
    (req) =>
      access(ctx, req, ['admin'], async (tx, a) => {
        if (!req.body.frozen) {
          fresh(ctx, a);
          requireThat(
            !(await tx.one('SELECT 1 FROM site_control WHERE quarantined')),
            409,
            'QUARANTINED',
            '请先完成灾备核对',
          );
        }
        await tx.query('UPDATE site_control SET frozen=$1', [req.body.frozen]);
        if (req.body.frozen) await recordDenial(ctx, tx, a.id, 'freeze', 'site');
        await audit(tx, ctx, a.id, 'emergency.freeze', 'site', req.body);
        return { frozen: req.body.frozen };
      }),
  );
  api.get(
    '/admin/audit',
    {
      schema: {
        ...admin,
        summary: '按角色查看审计记录',
        querystring: z.strictObject({
          ...pagination,
          target: z.string().max(100).optional(),
          scope: z.enum(['editorial', 'accounts', 'archive', 'emergency']),
        }),
      },
    },
    (req) =>
      access(ctx, req, ['publisher', 'admin', 'archivist'], async (tx, a) => {
        const { page, limit, target, scope } = req.query;
        switch (scope) {
          case 'editorial':
            permit(a, 'publisher');
            break;
          case 'accounts':
            permit(a, 'admin');
            break;
          case 'archive':
            permit(a, 'archivist');
            break;
          case 'emergency':
            permit(a, 'admin', 'publisher');
            break;
        }
        const prefixes = {
          editorial: '^(content|media)\\.',
          accounts: '^(account|ops)\\.',
          archive: '^archive\\.',
          emergency: '^emergency\\.',
        };
        return {
          page,
          limit,
          items: await tx.query(
            'SELECT * FROM audit WHERE action ~ $1 AND ($2::text IS NULL OR target=$2) ORDER BY seq DESC LIMIT $3 OFFSET $4',
            [prefixes[scope], target ?? null, limit, (page - 1) * limit],
          ),
        };
      }),
  );
}
