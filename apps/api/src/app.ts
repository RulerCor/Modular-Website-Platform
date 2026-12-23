import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import { jsonSchemaTransform, serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { apiPrefix, Problem, requireThat, typed, type Context } from './core/shared.js';
import type { Settings } from './core/config.js';
import { Database } from './core/db.js';
import { enhanceContract } from './core/openapi.js';
import { attachPortal } from './accounts/portal.js';
import { initializeAccounts } from './accounts/session.js';
import { providers, type Provider } from './accounts/providers.js';
import { authRoutes } from './accounts/login.js';
import { adminRoutes } from './accounts/admin.js';
import { editorRoutes } from './editor/routes.js';
import { deskRoutes } from './editor/desk.js';
import { archiveRoutes } from './archive/routes.js';
import { assetRoutes } from './assets/routes.js';
import { maxUpload } from './assets/store.js';
import { publicRoutes } from './catalog/routes.js';
import { loadSeoSite, seoRoutes } from './catalog/seo-routes.js';

export async function buildApp(
  config: Settings,
  overrides: { now?: () => Date; providers?: Map<string, Provider>; seoIndexPath?: string } = {},
) {
  const seo = await loadSeoSite(
    config,
    overrides.seoIndexPath ?? (config.mode === 'test' ? undefined : process.env.SEO_WEB_INDEX),
  );
  const db = await Database.open(config.database);
  const app = Fastify({
    logger: false,
    requestIdHeader: false,
    genReqId: () => randomUUID(),
    bodyLimit: 2 * 1024 * 1024,
    requestTimeout: 30000,
  });
  app.addHook('onClose', async () => db.close());
  try {
    const ctx: Context = {
      config,
      db,
      now: overrides.now ?? (() => new Date()),
      providers: overrides.providers ?? providers(config),
    };
    await initializeAccounts(ctx);
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    await app.register(helmet, {
      crossOriginResourcePolicy: { policy: 'same-site' },
      hsts: config.mode === 'production',
    });
    await app.register(cookie);
    const origins = [
      config.apiOrigin,
      ...(config.alternateOrigin ? [config.alternateOrigin] : []),
      ...(config.webOrigin ? [config.webOrigin] : []),
    ];
    await app.register(cors, {
      origin: origins,
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    });
    await app.register(rateLimit, { global: false });
    await app.register(multipart, {
      limits: { files: 1, fields: 2, parts: 4, fileSize: maxUpload },
      throwFileSizeLimit: true,
    });
    await app.register(swagger, {
      openapi: {
        openapi: '3.1.0',
        info: {
          title: 'Modular Website Platform API',
          version: '1.0.0',
          description:
            '原子发布，版本化稿件，成员档案及资料分享。管理写入使用站点会话，非浏览器调用加 X-Site-Request: 1。',
        },
        components: { securitySchemes: { session: { type: 'apiKey', in: 'cookie', name: 'team_session' } } },
      },
      transform: jsonSchemaTransform,
      transformObject: enhanceContract,
    });
    app.addHook('onRequest', async (req, reply) => {
      reply
        .header('cache-control', 'private, no-store')
        .header('X-Request-ID', req.id)
        .header('X-Robots-Tag', 'noindex');
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        const origin = req.headers.origin;
        requireThat(
          origin ? origins.includes(origin) : req.headers['x-site-request'] === '1',
          403,
          'ORIGIN',
          '请从获准的站点操作，命令行请携带 X-Site-Request: 1',
        );
      }
    });
    if (config.portalDatabase) attachPortal(app, ctx, config.portalDatabase);
    app.setNotFoundHandler((req, reply) =>
      reply.code(404).send({ error: { code: 'NOT_FOUND', message: '接口不存在', requestId: req.id } }),
    );
    app.setErrorHandler(
      (err: Error & { statusCode?: number; code?: string; validation?: unknown[] }, req, reply) => {
        let p: Problem;
        if (err instanceof Problem) p = err;
        else if (err instanceof z.ZodError)
          p = new Problem(
            400,
            'INVALID_INPUT',
            '请检查输入字段',
            err.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
          );
        else if (err.validation)
          p = new Problem(
            400,
            'INVALID_INPUT',
            '请检查输入字段',
            err.validation.map((x) => {
              const issue = x as { instancePath: string; message: string };
              return { field: issue.instancePath, message: issue.message };
            }),
          );
        else if (err.code === '23505' || err.code === '23503')
          p = new Problem(409, 'CONFLICT', '对象已存在或仍被其他记录引用');
        else if (
          err.code &&
          ['ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET', '57P01', '57P02', '57P03', '53300'].includes(err.code)
        ) {
          reply.header('Retry-After', '30');
          p = new Problem(503, 'UNAVAILABLE', '内容服务暂时不可用，请稍后重试');
        } else if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500)
          p = new Problem(
            err.statusCode,
            'REQUEST_ERROR',
            err.statusCode === 413 ? '上传或请求超出限制' : '请求格式不正确或操作过于频繁',
          );
        else {
          console.error('API request failed', req.id, req.method, req.routeOptions.url, err.name, err.code);
          if (config.mode === 'test') console.error(err);
          p = new Problem(500, 'SERVER_ERROR', '处理失败，请凭请求编号联系维护者');
        }
        return reply
          .code(p.status)
          .send({ error: { code: p.code, message: p.message, fields: p.fields, requestId: req.id } });
      },
    );
    app.get('/', { schema: { tags: ['运行状态'], summary: 'API 入口与可用数据链接' } }, async () => ({
      api: apiPrefix,
      spec: '/openapi.json',
      ready: '/health/ready',
      links: {
        site: `${apiPrefix}/site`,
        home: `${apiPrefix}/resolve?path=/`,
        posts: `${apiPrefix}/posts`,
        ...Object.fromEntries(
          Object.entries(config.features)
            .filter(([, on]) => on)
            .map(([key]) => [key, `${apiPrefix}/${key}`]),
        ),
      },
    }));
    app.get('/health/live', { schema: { tags: ['运行状态'], summary: '进程存活状态' } }, async () => ({
      ok: true,
    }));
    app.get(
      '/health/ready',
      { schema: { tags: ['运行状态'], summary: '数据库就绪状态' } },
      async (_, reply) => {
        try {
          await db.read((tx) => tx.required('SELECT 1 FROM site_control'));
          return { ready: true };
        } catch {
          return reply.code(503).send({ ready: false });
        }
      },
    );
    app.get('/openapi.json', { schema: { hide: true } }, async () => app.swagger());
    if (seo) seoRoutes(app, ctx, seo);
    await app.register(
      async (scope) => {
        const api = typed(scope);
        authRoutes(api, ctx);
        adminRoutes(api, ctx);
        editorRoutes(api, ctx);
        deskRoutes(api, ctx);
        archiveRoutes(api, ctx);
        assetRoutes(api, ctx);
        publicRoutes(api, ctx);
      },
      { prefix: apiPrefix },
    );
    await app.ready();
    if (config.mode === 'demo') {
      const { seedDemo } = await import('./operations/demo.js');
      await seedDemo(app, ctx);
    }
    return { app, ctx };
  } catch (err) {
    await app.close();
    throw err;
  }
}
