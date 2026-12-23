# Modular Website Platform API

**用一套 HTTP 接口管理站点、发布内容并控制资料访问。** 后端可独立运行，也可以为[随附的 React 网站](../web/src)或其他客户端提供数据。所有模块在同一个 Fastify 进程内工作，客户端通过接口访问内容，无需连接数据库。

**One HTTP API for site settings, publishing and access-controlled resources.** Run the backend on its own, use the supplied React client or build your own. Modules share a Fastify process. Clients need no database access.

[仓库首页 · Overview](../../README.md) · [应用入口 · Server](src/app.ts) · [全模块契约 · Contract](../../docs/backend/openapi.json) · [配置 · Configuration](.env.example) · [English](#english)

## 直接试用

在仓库根目录使用 Node.js 24.12+ 和 pnpm 11。以下命令只启动本机临时 API，关闭后数据清空。若已经运行 `pnpm dev`，可直接复用它的 API。

```sh
pnpm install --frozen-lockfile
pnpm dev:api
```

| GET | 返回值 · Response |
| --- | --- |
| [`/`](http://127.0.0.1:8347/) | 启用的入口与健康检查 · Active entry points and health checks |
| [`/api/v1/site`](http://127.0.0.1:8347/api/v1/site) | 站点信息、导航、文章分类、模块开关 · Branding, menus, categories and enabled modules |
| [`/api/v1/resolve?path=/`](http://127.0.0.1:8347/api/v1/resolve?path=/) | 已发布的首页和有序区块 · Published homepage with ordered blocks |
| [`/api/v1/posts`](http://127.0.0.1:8347/api/v1/posts) | 文章列表 · Published posts |
| [`/api/v1/capabilities`](http://127.0.0.1:8347/api/v1/capabilities) | 启用的模块、分页和上传限制 · Feature flags, pagination and upload limits |
| [`/openapi.json`](http://127.0.0.1:8347/openapi.json) | 当前实例注册的接口 · Endpoints registered on this instance |

### 可运行示例

在默认演示配置下，将下段保存为 `demo.mjs`，另开终端执行 `node demo.mjs`。先以访客身份读取首页，再使用临时成员会话读取内部资料并退出。不要把会话输出到日志。`/auth/demo` 仅供本机演示和自动化测试。

With the default demo running, save this as `demo.mjs` and run `node demo.mjs` in another terminal. It reads the public homepage, signs in as a demo member, lists internal resources and signs out. Keep cookies out of logs. The demo login is available only in local demo and test modes.

```js
const base = 'http://127.0.0.1:8347/api/v1'
const site = await fetch(base + '/site').then(r => r.json())
const home = await fetch(base + '/resolve?path=/').then(r => r.json())
console.log(site.site.title, home.blocks.map(block => block.type))

const login = await fetch(base + '/auth/demo', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Site-Request': '1' },
  body: JSON.stringify({ as: 'member' })
})
if (!login.ok) throw new Error('Start the local demo first')
const cookie = login.headers.getSetCookie()[0].split(';')[0]
const files = await fetch(base + '/team/resources?visibility=team', {
  headers: { cookie }
}).then(r => r.json())
console.log(files.items.map(file => file.title))
await fetch(base + '/auth/logout', {
  method: 'POST',
  headers: { cookie, 'X-Site-Request': '1' }
})
```

## 后端结构

[启动程序](src/main.ts)读取配置。[应用入口](src/app.ts)完成数据库连接、账号初始化、请求校验和路由装配。公开读取和编辑写入分别处理。

| 目录 | 职责 · Responsibility |
| --- | --- |
| [`src/core`](src/core) / [`migrations`](migrations) | 配置、事务、迁移、接口契约、撤销记录 · Configuration, transactions, migrations, OpenAPI and revocation records |
| [`src/accounts`](src/accounts) | OAuth、OIDC、会话、邀请、角色和审计 · Identity providers, sessions, invitations, roles and audit |
| [`src/editor`](src/editor) | 内容模型、草稿、引用校验、预览、送审、发布和恢复 · Models, drafts, references, preview, review, release and restore |
| [`src/catalog`](src/catalog) | 按访客或成员权限读取当前版本，解析网址、搜索和列表 · Audience-specific published views, URL resolution, search and lists |
| [`src/archive`](src/archive) | 私有档案、公开简介、逐版本授权及撤销 · Private records, public profiles and per-revision consent |
| [`src/assets`](src/assets) | 上传、图片处理、授权用途和下载鉴权 · Uploads, image processing, permission scopes and download checks |
| [`src/operations`](src/operations) | 演示数据、接口生成、内容迁移和灾备 · Demo data, contract generation, transfers and recovery |

### 接入自己的前端

先读取 `/api/v1/site` 和 `/api/v1/capabilities`，按启用的模块展示导航。在 `/api/v1/resolve` 的 `path` 参数传入站内路径，根据返回区块的 `type` 渲染页面。用 `/api/v1/posts`、`/api/v1/search?q=…` 和启用的集合路由构建列表。未发布的首页返回 404，新站可以显示初始化引导。

- 带身份的浏览器请求需要保留会话 Cookie。跨源请求使用 `credentials: 'include'` 并配置允许的前端来源。默认客户端通过同源 `/api` 访问后端。
- 写请求须来自允许的 `Origin`。没有 `Origin` 的命令行客户端需要附带 `X-Site-Request: 1`。鉴权仍需要有效会话和相应角色。
- 对接时优先读取当前实例的 `/openapi.json`。仓库中的 [OpenAPI 文件](../../docs/backend/openapi.json) 展示所有模块。通用草稿模型包含可选类型，客户端还需结合 `features` 判断哪些类型可创建。

### 从草稿到上线

所有路径均以 `/api/v1` 开头。工作台使用下列接口操作同一份稿件。

| 步骤 · Step | 请求 · Request |
| --- | --- |
| 读取可用模板 · List templates | `GET /editor/templates` |
| 创建草稿 · Create a draft | `POST /editor/documents` |
| 保存完整内容 · Save the full draft | `PUT /editor/documents/{id}`，提交 `expectedVersion` 和 `data` |
| 预览和检查依赖 · Preview and validate | `GET /editor/documents/{id}/preview` |
| 送审、发布或撤回 · Submit, publish or withdraw | `POST /editor/documents/{id}/commands`，提交 `action`、`expectedVersion` 及操作所需字段 |
| 查看历史 · Inspect revisions | `GET /editor/documents/{id}/history` |

每次写入后使用返回的新版本号。发生 409 冲突时先读取最新稿件，再决定如何合并。命令接口支持 `Idempotency-Key`，同一动作重试时沿用相同的键和请求体。`replayed: true` 代表此前的操作结果，当前状态请重新读取。恢复旧版本只会生成草稿。

扩展区块时，从[模型](src/editor/model.ts)、[发布校验](src/editor/validate.ts)和[公开视图](src/catalog/view.ts)开始，再更新[表单](../web/src/fields.tsx)和[渲染器](../web/src/content.tsx)。如果改变了 API，请运行 `pnpm openapi` 和 `pnpm verify`。数据库结构变更应增加新的编号迁移文件，已执行的迁移有校验记录。

## 正式运行

1. 通过运行环境或 `apps/api/.env` 注入[配置](.env.example)。设置 `NODE_ENV=production`，配置 PostgreSQL 的 `DATABASE_URL`、独立持久化的 `REVOCATION_LOG`，以及不带尾斜线的 HTTPS 地址 `API_ORIGIN`。使用前端时设置 `WEB_ORIGIN`，让第三方登录成功或失败都返回前端。请勿提交真实凭据。
2. 独立部署设置 `GITHUB_CLIENT_ID` 和 `GITHUB_CLIENT_SECRET`。默认 `DEPLOYMENT_IDENTITY_POLICY=multi-provider`，还需要 `OIDC_PROVIDERS` 中的独立 OpenID Connect 身份来源；设为 `github-only` 时 `OIDC_PROVIDERS` 必须为空且不能启用门户联动。为实际启用的每个提供方注册 `{API_ORIGIN}/api/v1/auth/{provider}/callback`，GitHub 的 `{provider}` 为 `github`。
3. 新库用 `BOOTSTRAP_ADMINS` 配置至少两位不同的管理员。多来源模式要求至少两个不同身份来源；GitHub 单一来源要求填写已核实、互不相同的 GitHub 数字用户 ID（用字符串）。多来源模式使用 GitHub 数字 ID 或 OIDC 的 `sub`，不使用昵称或邮箱。已有用户后在管理界面授权；切换已有站到 GitHub 单一来源前，先确认两位现有管理员能用 GitHub 登录，切换不会重跑初始化，旧的非 GitHub 会话不再被接受。
4. 从仓库根目录执行 `pnpm --filter @website/api build` 和 `pnpm start`。服务会校验并执行迁移。保留 `apps/api/migrations` 目录。用 `/health/live` 检查进程，`/health/ready` 检查数据库。开发、测试和生产使用各自的数据库。
5. 如需自带前端，执行 `pnpm build`，托管 `apps/web/dist`。前端页面回退到 `index.html`，优先转发 `/api/` 到后端并禁用缓存。推荐将两个 origin 设为同一个公开 HTTPS 地址。可按需转发 `/openapi.json`。数据库、撤销日志与备份要放在公开目录之外。启用 `/sitemap.xml`、`robots.txt` 和服务端分享元数据，请用 [SEO 部署指南](../../docs/deployment/seo.md) 中的同源反代配置。

新站登录后进入「内容工作台」。先发布「站点设置」和一个「分类」，再创建「页面」并把页面位置设为「首页」。创建导航时选择已发布的目标。工作区邀请需要管理员复核。管理员角色负责账号管理，日常发布需要发布员角色。只需要独立投稿的人员可以授予 `contributor`：其工作台只列出自己的文章，不能发布、查看别人的草稿或访问共享素材库。

**迁移和恢复。** `pnpm ops help` 列出命令。`export` / `import` 用于迁移可编辑内容，包内可能包含草稿，导入后须审核发布。`backup` / `restore` 用于加密灾备，需从环境提供至少 32 个随机字符的 `BACKUP_PASSPHRASE`。恢复目标必须是空库，恢复时重放独立撤销日志。加密灾备保留文章归属；可携内容包不带账号或归属。隔离期间若不足两名可登录的管理员，线下核实新账号后，可用 `add-recovery-admins --reviewed` 补入新管理员：默认模式仍须不同登录来源，GitHub-only 模式使用不同的 GitHub 数字账号 ID，不复用已有身份。核实后使用 `accept-recovery --reviewed` 解除隔离，发布仍暂停，需管理员另行恢复。

## English

### Integrate

Use Node.js 24.12+ and pnpm 11. Run `pnpm install --frozen-lockfile` and `pnpm dev:api` at the repository root. The local in-memory demo resets on shutdown. If `pnpm dev` is running, reuse its API. See the [runnable example](#可运行示例) and the [module map](#后端结构).

Read `/api/v1/site` and `/api/v1/capabilities` first. Pass a site path to `/api/v1/resolve?path=/` and render its ordered blocks by `type`. Use `/api/v1/posts`, `/api/v1/search?q=…` and enabled collection routes for lists. An unpublished homepage returns 404. Use the live `/openapi.json` for registered routes. The repository contract covers all modules. Gate optional draft types on `features`.

Send session cookies on authenticated requests. For cross-origin browser calls, set `credentials: 'include'` and allow the frontend origin. Writes require an allowed `Origin`. Non-browser clients without that header must send `X-Site-Request: 1`. Session and role checks still apply.

Follow the [publishing sequence](#从草稿到上线) under `/api/v1`. Send the complete `data` with `expectedVersion` for saves and the `action` with `expectedVersion` for commands. Use the returned version for the next edit. On HTTP 409, reread before merging. Retry a command with the same `Idempotency-Key` and body. A replay reports the original result. Reload for current state. Restoring an older version creates a draft.

To add a block, extend the [model](src/editor/model.ts), [publication checks](src/editor/validate.ts), [catalog view](src/catalog/view.ts), [form](../web/src/fields.tsx) and [renderer](../web/src/content.tsx). Run `pnpm openapi` after contract changes and `pnpm verify` before shipping. Add new numbered SQL migrations. Applied migrations are checked for changes.

### Production

1. Supply [settings](.env.example) via environment variables or `apps/api/.env`. Keep secrets out of source control. Set `NODE_ENV=production`, a PostgreSQL `DATABASE_URL`, a separate durable `REVOCATION_LOG` and an HTTPS `API_ORIGIN` without a trailing slash. Set `WEB_ORIGIN` for browser login redirects, including errors.
2. Configure GitHub OAuth credentials. `DEPLOYMENT_IDENTITY_POLICY=multi-provider` (the default) also requires a separate OpenID Connect provider with at least two bootstrap admins from distinct providers. `github-only` instead requires empty `OIDC_PROVIDERS`, no portal integration, and at least two distinct, verified numeric GitHub IDs in `BOOTSTRAP_ADMINS` on a new site. Use strings for the numeric IDs. Register `{API_ORIGIN}/api/v1/auth/{provider}/callback` for each enabled provider. Manage subsequent users in the UI. Before switching an existing site to GitHub-only, verify two active admins can use GitHub: startup does not rerun bootstrap, and non-GitHub sessions stop being accepted.
3. Run `pnpm --filter @website/api build` and `pnpm start`. Keep `apps/api/migrations` available at runtime. Startup checks and applies migrations. Use separate databases per environment. Check `/health/live` and `/health/ready` for process and database readiness.
4. To use the supplied frontend, run `pnpm build` and host `apps/web/dist`. Proxy `/api/` without caching before the SPA fallback to `index.html`. Prefer a single public HTTPS origin for both settings. Optionally proxy `/openapi.json`. Keep data, logs and backups outside the web root. To serve `sitemap.xml`, `robots.txt` and share metadata, follow the [optional SEO deployment guide](../../docs/deployment/seo.md).
5. In the editor, publish site settings, a category, a page in the homepage slot and a menu targeting published content. Workspace invitations need administrator review. Account administration and publishing are distinct roles.

Run `pnpm ops help` for data operations. Content exports may contain drafts. Review before republishing imported content. Encrypted backup and restore require a random `BACKUP_PASSPHRASE` of at least 32 characters. Restore into an empty database with the separate revocation log. After verification, `accept-recovery --reviewed` lifts quarantine. Publication remains paused until an administrator resumes it.
