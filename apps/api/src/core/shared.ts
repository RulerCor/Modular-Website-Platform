import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Settings } from './config.js';
import type { Database, Tx } from './db.js';
import type { Provider } from '../accounts/providers.js';

export const typed = (app: FastifyInstance) => app.withTypeProvider<ZodTypeProvider>();
export type Api = ReturnType<typeof typed>;
export interface Context {
  db: Database;
  config: Settings;
  now: () => Date;
  providers: Map<string, Provider>;
}
export const uuid = z.uuid();
export const idParam = z.strictObject({ id: uuid });
export const iso = z.iso.datetime({ offset: true });
export const version = z.number().int().positive();
export const reason = z.string().trim().min(1).max(300);
export const pagination = {
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(12),
};
export const search = z.string().trim().max(100).optional();
export type Pagination = { page: number; limit: number };
export function paginate<T>(rows: T[], { page, limit }: Pagination) {
  return {
    items: rows.slice((page - 1) * limit, page * limit),
    total: rows.length,
    page,
    limit,
    pages: Math.ceil(rows.length / limit),
  };
}
export function token() {
  return randomBytes(32).toString('base64url');
}
export function digest(input: string | Buffer) {
  return createHash('sha256').update(input).digest('hex');
}
export class Problem extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields?: unknown,
  ) {
    super(message);
  }
}
export function requireThat(
  ok: unknown,
  status: number,
  code: string,
  message: string,
  fields?: unknown,
): asserts ok {
  if (!ok) throw new Problem(status, code, message, fields);
}
export function found<T>(obj: T | undefined | null, message = '内容不存在或未公开'): T {
  if (obj === undefined || obj === null) throw new Problem(404, 'NOT_FOUND', message);
  return obj;
}
export function expectVersion(actual: number, expected: number) {
  requireThat(actual === expected, 409, 'VERSION_CONFLICT', '内容已变更，请重新载入或比较修改', {
    currentVersion: actual,
  });
}
export async function audit(
  tx: Tx,
  ctx: Context,
  actor: string | null,
  action: string,
  target: string,
  detail: Record<string, unknown> = {},
) {
  await tx.query('INSERT INTO audit(occurred_at,actor_id,action,target,detail) VALUES($1,$2,$3,$4,$5)', [
    ctx.now(),
    actor,
    action,
    target,
    JSON.stringify(detail),
  ]);
}
export const role = z.enum(['admin', 'publisher', 'editor', 'archivist', 'member', 'contributor']);
export type Role = z.infer<typeof role>;
export const roles = z
  .array(role)
  .min(1)
  .max(role.options.length)
  .refine((arr) => new Set(arr).size === arr.length, '角色不能重复');
export interface Actor {
  id: string;
  label: string;
  roles: Role[];
  term_end: Date | null;
  authenticated_at: Date;
  identity_id: string | null;
}
export function may(actor: Actor, capability: Role) {
  return (
    actor.roles.includes(capability) ||
    (capability === 'editor' && actor.roles.includes('publisher')) ||
    capability === 'member'
  );
}
export function permit(actor: Actor, ...anyOf: Role[]) {
  requireThat(
    anyOf.some((p) => may(actor, p)),
    403,
    'FORBIDDEN',
    '当前角色无权执行此操作',
  );
}
export const authDoc = [{ session: [] as string[] }];
export const apiPrefix = '/api/v1';
