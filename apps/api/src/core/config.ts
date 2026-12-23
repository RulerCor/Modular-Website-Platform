import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';

export const oidcConfig = z.strictObject({
  id: z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,39}$/)
    .refine((v) => v !== 'github' && v !== 'demo'),
  label: z.string().trim().min(1).max(48),
  issuer: z.url({ protocol: /^https$/ }),
  clientId: z.string().min(1),
  clientSecret: z.string().min(1),
  clientAuth: z.enum(['client_secret_basic', 'client_secret_post']).optional(),
});
export type OidcConfig = z.infer<typeof oidcConfig>;
const bootstrap = z.strictObject({
  provider: z.string().min(1),
  subject: z.string().min(1).max(300),
  label: z.string().min(1).max(80),
});
const identityPolicy = z.enum(['multi-provider', 'github-only']);
export interface Settings {
  mode: 'production' | 'demo' | 'test' | 'development';
  database: string;
  host: string;
  port: number;
  apiOrigin: string;
  webOrigin?: string;
  portalDatabase?: string;
  alternateOrigin?: string;
  features: { seasons: boolean; members: boolean; resources: boolean };
  deploymentIdentityPolicy?: z.infer<typeof identityPolicy>;
  github?: { clientId: string; clientSecret: string };
  oidc: OidcConfig[];
  owners: z.infer<typeof bootstrap>[];
  ledger?: string;
}
export function validateGitHubBootstrap(owners: Settings['owners']) {
  if (
    owners.some(({ provider, subject }) => {
      const id = Number(subject);
      return provider !== 'github' || !Number.isSafeInteger(id) || id <= 0 || String(id) !== subject;
    })
  )
    throw new Error('github-only 的 BOOTSTRAP_ADMINS 只接受已核实的 GitHub 数字账号 ID 字符串');
  if (owners.length < 2 || new Set(owners.map(({ subject }) => subject)).size !== owners.length)
    throw new Error('github-only 的 BOOTSTRAP_ADMINS 需要至少两个不同且不重复的 GitHub 账号 ID');
}
function parseJson<T>(key: string, schema: z.ZodType<T>): T {
  try {
    return schema.parse(JSON.parse(process.env[key] || '[]'));
  } catch {
    throw new Error(`${key} 配置格式无效，请检查 .env.example`);
  }
}
function origin(value: string | undefined, prod: boolean) {
  const u = new URL(value || 'invalid:');
  if (!(prod ? ['https:'] : ['https:', 'http:']).includes(u.protocol) || u.origin !== value)
    throw new Error('请将 API_ORIGIN / WEB_ORIGIN 设置为不含路径和尾斜线的站点地址，正式环境要求 HTTPS');
  return u.origin;
}
export async function settings(demo = false): Promise<Settings> {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const env = process.env;
  if (env.NODE_ENV && !['development', 'production', 'test'].includes(env.NODE_ENV))
    throw new Error('NODE_ENV 不是支持的环境；正式服务请明确设为 production');
  const prod = env.NODE_ENV === 'production';
  if (prod && demo) throw new Error('正式环境禁用演示登录');
  const port = z.coerce
    .number()
    .int()
    .min(1)
    .max(65535)
    .parse(demo ? env.DEMO_PORT || 8347 : env.PORT || 8347);
  const mode = demo ? 'demo' : prod ? 'production' : 'development';
  const flag = (name: string, fallback = true) => {
    const value = env[name];
    if (value === undefined) return fallback;
    if (value !== 'true' && value !== 'false') throw new Error(`${name} 只能为 true 或 false`);
    return value === 'true';
  };
  const features = {
    // Existing persistent installations keep their collections unless explicitly disabled.
    seasons: flag('ENABLE_SEASONS', !demo),
    members: flag('ENABLE_MEMBERS'),
    resources: flag('ENABLE_RESOURCES'),
  };
  if (demo)
    return {
      mode,
      host: '127.0.0.1',
      apiOrigin: `http://127.0.0.1:${port}`,
      port,
      webOrigin: 'http://127.0.0.1:5173',
      database: 'memory://',
      features,
      oidc: [],
      owners: [],
    };
  const policy = identityPolicy.safeParse(env.DEPLOYMENT_IDENTITY_POLICY ?? 'multi-provider');
  if (!policy.success) throw new Error('DEPLOYMENT_IDENTITY_POLICY 只能为 multi-provider 或 github-only');
  const deploymentIdentityPolicy = policy.data;
  const githubOnly = deploymentIdentityPolicy === 'github-only';
  const apiOrigin = origin(env.API_ORIGIN || `http://127.0.0.1:${port}`, prod);
  const webOrigin = env.WEB_ORIGIN ? origin(env.WEB_ORIGIN, prod) : undefined;
  const portalDatabase = env.PORTAL_DATABASE ? resolve(env.PORTAL_DATABASE) : undefined;
  if (githubOnly && portalDatabase) throw new Error('github-only 不能与 PORTAL_DATABASE 同时启用');
  const alternateOrigin =
    portalDatabase && env.PORTAL_ALTERNATE_ORIGIN ? origin(env.PORTAL_ALTERNATE_ORIGIN, prod) : undefined;
  if (portalDatabase && (!existsSync(portalDatabase) || (env.HOST && env.HOST !== '127.0.0.1')))
    throw Error('门户集成需要已初始化的本机数据库和回环监听');
  const oidc = parseJson('OIDC_PROVIDERS', z.array(oidcConfig));
  const owners = parseJson('BOOTSTRAP_ADMINS', z.array(bootstrap));
  const github =
    env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET
      ? { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET }
      : undefined;
  if (githubOnly) {
    if (!github?.clientId.trim() || !github.clientSecret.trim())
      throw new Error('github-only 需要配置 GITHUB_CLIENT_ID 和 GITHUB_CLIENT_SECRET');
    if (oidc.length) throw new Error('github-only 要求 OIDC_PROVIDERS 为空');
    // With an existing user database, bootstrap can be omitted. Fresh databases check it again at startup.
    if (owners.length) validateGitHubBootstrap(owners);
  }
  if (
    new Set(oidc.map((x) => x.id)).size !== oidc.length ||
    new Set(oidc.map((x) => x.issuer)).size !== oidc.length
  )
    throw new Error('OIDC 名称与签发者必须唯一');
  if (prod && (!/^postgres(ql)?:\/\//.test(env.DATABASE_URL || '') || !env.REVOCATION_LOG))
    throw new Error('正式环境需配置 PostgreSQL 及撤销记录路径');
  if (prod && !githubOnly && !portalDatabase && (!github || !oidc.length))
    throw new Error('正式环境的独立多源登录需配置 GitHub 及独立 OIDC');
  const database = env.DATABASE_URL || resolve('.data/site');
  if (!/^postgres(ql)?:\/\//.test(database) && database !== 'memory://')
    await mkdir(database, { recursive: true });
  return {
    mode,
    database,
    host: env.HOST || '127.0.0.1',
    port,
    apiOrigin,
    webOrigin,
    features,
    portalDatabase,
    alternateOrigin,
    deploymentIdentityPolicy,
    github,
    oidc,
    owners,
    ledger: resolve(env.REVOCATION_LOG || '.data/revocations.ndjson'),
  };
}
