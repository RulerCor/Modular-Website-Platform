# Modular Website Platform

**一套可自托管的模块化网站架构，包含独立后端、可视化内容工作台和可替换的 React 前端。** 你可以直接搭建机构官网、工作室网站或社区资料站，也可以只运行 API，接入自己的前端。编辑在浏览器里调整导航、编排页面和发布文章，日常更新无需重新部署。

**A self-hosted website platform with a standalone API, a visual editor and a replaceable React frontend.** Launch an organization site, studio or community library, or use just the backend with your own client. Editors can change navigation, compose pages and publish posts without redeploying.

**[从模板建站 · Use this template](https://github.com/RulerCor/Modular-Website-Platform/generate)**　·　[后端指南 · API](apps/api/README.md)　·　[服务入口](apps/api/src/app.ts)　·　[OpenAPI 3.1](docs/backend/openapi.json)　·　[前端 · Web](apps/web/src)　·　[English](#english)

![访客页面、可视化工作台和自定义客户端共用独立 API，生产使用 PostgreSQL，本机演示使用 PGlite。The React site, visual editor and custom clients share one API.](docs/architecture.svg)

## 从哪里开始

| 想完成什么 | 运行或查看 |
| --- | --- |
| 试用完整网站和编辑后台 | `pnpm dev` · [访客首页](http://127.0.0.1:5173/) · [内容工作台](http://127.0.0.1:5173/studio) |
| 只运行后端，接自己的网页或应用 | `pnpm dev:api` · [运行时接口](http://127.0.0.1:8347/openapi.json) · [请求示例](apps/api/README.md) |
| 换品牌、改版式或增加页面区块 | [站点设置与表单](apps/web/src/fields.tsx) · [内容渲染](apps/web/src/content.tsx) · [服务端内容模型](apps/api/src/editor/model.ts) |
| 交接给下一任网站运营 | [运营与交接清单](docs/deployment/handoff.md) |
| 部署长期运行的站点 | [配置样例](apps/api/.env.example) · [生产配置与数据管理](apps/api/README.md#正式运行) |

## 本机试用

安装 **Node.js 24.12+** 和 **pnpm 11**。以下命令会克隆示例并启动整站。如果已从模板创建了自己的仓库，请改用新仓库的地址和目录。只试后端时，把最后一行换成 `pnpm dev:api`。两个命令会使用同一个 API 端口，请择一运行。

```sh
git clone https://github.com/RulerCor/Modular-Website-Platform.git
cd Modular-Website-Platform
pnpm install --frozen-lockfile
pnpm dev
```

打开 [Orbit Studio](http://127.0.0.1:5173/)，这是一个虚构的设计工作室。选择 **成员登录 → 管理者演示 → 我的账号 → 内容工作台**。窄屏可点击顶部的账号图标。

1. 选择「＋ 文章」，填写标题和正文，分类选「项目笔记」。保存草稿后点击「发布预览」。
2. 点击「送审」，再以有发布权限的账号确认发布。在新的访客窗口里查看首页的「近期动态」。
3. 在工作台打开「工作室开放日」页面，点击「在本页写文章」。新文章发布后，活动页会自动收录它。

演示用内存中的 PGlite，无需另装数据库或注册 OAuth 应用。**停止 API 后演示数据清空。** 仅限本机使用，请使用虚构资料。

## 哪些交给编辑，哪些留给开发者

| 日常操作 | 平台如何处理 |
| --- | --- |
| 调整页面与导航 | 编辑可以排序和隐藏区块、设置主视觉、更换站点标志、挑选菜单目标。隐藏入口只改变导航，停止公开请撤回内容。 |
| 写稿与送审 | 可直接粘贴带格式的稿件，添加小标题、列表、引用、链接和获准的配图。编辑保存、预览并送审，发布员可退回或发布；恢复旧版会生成草稿。 |
| 站点预设与页面模板 | 发布员可从工作台选择开站预设；也可单独用页面模板做动态页、参与页或资料导览。预设只预填新建表单，保存才生成草稿，不覆盖或发布现有内容。 |
| 合集与公共渠道 | 在页面中用「有序合集」编排已公开的文章、页面和资料；在「站点设置」管理邮箱、外链、二维码与限时入口，可同时复用于页脚与页面。空渠道不显示。 |
| 上线检查 | 工作台检查是否缺首页、公开导航目标是否可用、文章是否缺少可公开的封面；检查当前公开版本，不抓取外链。 |
| 账户与权限 | 支持邀请复核、身份绑定、任期、角色和审计。投稿人仅能编辑及送审自己的文章，编辑可接手审改，发布员负责上线。投稿人没有素材库权限。 |
| 成员与文件 | 内部档案和公开简介分开，公开简介按版本授权。共享资料可设为公开或仅内部可见，下载时重新检查版本、权限和期限。 |

全新版式、自定义业务逻辑或新的内容类型由开发者在代码中扩展。后端是一个按业务模块组织的 Fastify 服务，通过 `/api/v1` 向浏览器和其他客户端提供数据。默认网页和工作台在同一个 React 项目中，后端可以独立构建、运行和测试。

**按站点选择模块。** 在 [API 配置](apps/api/.env.example) 中设置 `ENABLE_MEMBERS`、`ENABLE_RESOURCES` 和 `ENABLE_SEASONS`，重启 API 生效。默认演示启用成员和资料，关闭赛季。三个开关都设为 `false` 时，仍可使用页面、文章、导航、搜索和发布流程。未显式设置赛季开关的旧持久站点继续启用赛季。

**可选的行业示例。** [机器人队伍门户](apps/portal/README.md) 展示了如何加入赛季、机器人对比、活动报名和资料分区。它使用独立的 SQLite 数据库，可以与工作台联动。通用网站和独立 API 均可单独运行。

## 构建与验证

`pnpm build` 生成 `apps/api/dist` 与 `apps/web/dist`。`pnpm start` 只启动已配置的持久后端，网页需要单独托管。正式运行使用 HTTPS、PostgreSQL 和持久化的撤销日志。独立部署默认使用 GitHub OAuth 与独立 OIDC；小团队也可配置 `DEPLOYMENT_IDENTITY_POLICY=github-only`，新站需两个不同的 GitHub 管理员账号。详见[后端指南](apps/api/README.md#正式运行)。需要站点地图 XML 和服务端分享卡片时，按 [SEO 部署指南](docs/deployment/seo.md) 启用。

| 命令 · Command | 用途 · Purpose |
| --- | --- |
| `pnpm verify` | 格式、类型、构建、后端测试 · Formatting, types, builds and API tests |
| `pnpm test:web` | 从空库建站、编辑发布和访问控制 · Empty-site setup, publishing and access control |
| `pnpm openapi` | 生成全模块接口文件 · Regenerate the full-module API contract |
| `pnpm ops help` | 查看迁移、导出、备份和恢复命令 · List migration, export, backup and recovery commands |
| `pnpm test:portal` / `pnpm test:workspace` | 可选门户及其联动测试 · Optional portal and integration tests |

浏览器测试默认使用 Windows 上的 Edge 或其他平台的 Chrome。可通过 `BROWSER_CHANNEL` 指定已安装的浏览器渠道。

## English

### Try the platform

Use **Node.js 24.12+** and **pnpm 11**. Clone this project or [create a repository from the template](https://github.com/RulerCor/Modular-Website-Platform/generate). From the repository root, run `pnpm install --frozen-lockfile`, then choose one command.

- **`pnpm dev`** starts the [React website](http://127.0.0.1:5173/) and API. Open the account menu and choose **成员登录 → 管理者演示 → 我的账号 → 内容工作台** to enter the editor as a demo publisher. The supplied interface is in Chinese.
- **`pnpm dev:api`** starts only the [backend](http://127.0.0.1:8347/). Use the [live OpenAPI contract](http://127.0.0.1:8347/openapi.json) and [API examples](apps/api/README.md#english) to build your own client. Both commands use the same API port.

The fictional Orbit Studio demo runs locally in memory with PGlite. No OAuth app or external database is required. **Stopping the API clears demo data.** Keep the demo on loopback and use fictional data only.

Choose **＋ 文章**, write a title and body, pick **项目笔记**, save, preview, submit for review and publish. Open the homepage in a visitor window to see the new post. Use **在本页写文章** on the **工作室开放日** page to publish directly into its event feed.

### Adapt it to your site

Start from a site preset or page template; they prefill drafts and never publish or overwrite content. The visual editor supports structured rich text and formatted paste. Curate ordered collections and share a single set of public channels (links, email, QR images or time-limited actions) across pages and the footer. The studio also offers published-site launch checks.

Editors can arrange or hide blocks, update branding and edit menus. Hiding a link changes navigation. Withdraw a document to stop serving it. Publishers can return drafts for changes or release them. Concurrent edits trigger a conflict, and restoring an old version creates a draft.

GitHub OAuth and OpenID Connect support invitation review, linked identities, time-limited roles and audit records. The optional contributor role can edit and submit only its own posts without access to the shared media library. Private member records stay separate from public profiles, which require consent for each revision. Downloads recheck the active version, expiry and permissions.

The React website and editor share a project. One modular Fastify service provides `/api/v1`. Extend [content models](apps/api/src/editor/model.ts), [editing forms](apps/web/src/fields.tsx) and [rendering](apps/web/src/content.tsx) for custom layouts and workflows.

Set `ENABLE_MEMBERS`, `ENABLE_RESOURCES` and `ENABLE_SEASONS` in the [API configuration](apps/api/.env.example) and restart the API. The demo enables members and files. Existing persistent sites retain seasons unless disabled explicitly. With all three off, pages, posts, menus, search and publishing still work.

The optional [robotics portal](apps/portal/README.md#english) adds season archives, robot comparisons, event signups and resource sections. It uses its own SQLite store and can share sign-in with the editor. The standard site and API run independently of this example.

### Build and operate

`pnpm build` compiles the services. `pnpm start` runs the configured API. Host `apps/web/dist` separately. Production needs HTTPS, PostgreSQL and a durable revocation log. Standalone installations default to GitHub OAuth plus a separate OIDC provider; `DEPLOYMENT_IDENTITY_POLICY=github-only` supports two distinct GitHub administrators instead. See the [API guide](apps/api/README.md#english), the optional [server-rendered metadata setup](docs/deployment/seo.md), and the [command table](#构建与验证). Browser tests use Edge on Windows and Chrome elsewhere unless `BROWSER_CHANNEL` selects another installed channel.

## 许可证 · License

RulerCor 有权授权的原创内容采用 [MITNC 1.0](LICENSE)，限非商业用途。第三方内容保留各自的许可证。

Original material owned by RulerCor is available under [MITNC 1.0](LICENSE) for non-commercial use. Third-party material retains its own terms.
