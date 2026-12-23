import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { preview } from 'vite';
import { buildApp } from '../../api/dist/app.js';

// Exercise the compiled client and HTTP boundary against a disposable database.
async function website(t, mode, features) {
  const host = '127.0.0.1',
    port = 15173,
    baseURL = `http://${host}:${port}`;
  const { app } = await buildApp({
    mode,
    host,
    port: 0,
    webOrigin: baseURL,
    apiOrigin: 'http://127.0.0.1',
    database: 'memory://',
    features,
    oidc: [],
    owners: [],
  });
  t.after(() => app.close());
  const target = await app.listen({ host, port: 0 });
  const web = await preview({
    configFile: false,
    preview: { host, port, strictPort: true, proxy: { '/api': target } },
  });
  t.after(() => web.close());
  const browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : 'chrome'),
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ baseURL, reducedMotion: 'reduce' }),
    errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(7000);
  const text = (s) => page.getByText(s, { exact: true }).first();
  const click = (s) => text(s).click();
  const fill = (label, s) => page.getByLabel(label, { exact: true }).fill(s);
  return { page, browser, baseURL, text, click, fill, errors };
}

test('访客导航、内部下载、审核发布和撤回', { timeout: 90000 }, async (t) => {
  const { page, browser, baseURL, text, click, fill, errors } = await website(t, 'demo', {
    members: true,
    resources: true,
    seasons: false,
  });
  for (const width of [320, 768, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    await page.goto('/');
    await text('了解我们').waitFor();
    assert.equal(await page.title(), 'Orbit Studio');
    assert.doesNotMatch(await page.locator('body').innerText(), /FTC|8347|战队|赛季|机器人/);
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.evaluate(() => document.body.scrollWidth), width);
    if (width < 960) {
      await page.getByRole('button', { name: '导航' }).click();
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
    }
  }
  await page.getByRole('button', { name: '搜索' }).click();
  await fill('关键词', '测试');
  await page.getByLabel('提交搜索').click();
  await text('怎样整理一次测试记录？').waitFor();
  await page.goto('/resources');
  await page.locator('.entry').first().waitFor();
  assert.equal(await text('内部资料').count(), 0);
  await click('成员登录');
  await click('管理者演示');
  await click('我的账号');
  await page.getByRole('dialog').getByText('内部资料').click();
  await page.locator('.entry').first().click();
  const down = page.waitForEvent('download');
  await click('下载资料');
  assert.equal((await down).suggestedFilename(), 'team-demo.md');
  await page.goto('/studio');
  await text('内容工作台').waitFor();
  assert.equal(await page.getByText('＋ 赛季').count(), 0);
  await click('＋ 文章');
  await fill('标题', '联调样稿');
  await page.getByLabel('文章分类').selectOption({ label: '项目笔记' });
  await fill('正文', '正文联调示例。');
  await click('保存草稿');
  await text('草稿已保存').waitFor();
  await click('发布预览');
  await text('草稿预览').waitFor();
  await click('送审');
  await text('已送审').waitFor();
  await click('发布');
  await page.getByRole('dialog').getByRole('button', { name: '确认发布' }).click();
  await text('已发布').waitFor();
  const edit = page.url(),
    live = await text('查看线上版本').getAttribute('href');
  const visitor = await browser.newPage({ baseURL });
  await visitor.goto(live);
  await visitor.getByText('正文联调示例。', { exact: true }).waitFor();
  await page.goto(edit);
  await click('撤回');
  await fill('撤回原因', '核验撤回流程');
  await click('确认撤回');
  await text('已撤回').waitFor();
  await visitor.reload();
  await visitor.getByText('内容不存在或已停止公开').waitFor();
  await page.goto('/accounts');
  await page.getByText(/本机演示只提供临时账号/).waitFor();
  assert.equal(await text('邀请成员').count(), 0);
  assert.equal(await text('恢复身份').count(), 0);
  await page.goto('/studio?media=1');
  await text('核查许可').waitFor();
  await click('我的账号');
  await click('退出登录');
  await text('成员登录').waitFor();
  assert.deepEqual(errors, []);
});

test('从空数据库建站，设置品牌、发布首页并保持可选模块关闭', { timeout: 60000 }, async (t) => {
  const { page, browser, baseURL, text, click, fill, errors } = await website(t, 'test', {
    members: false,
    resources: false,
    seasons: false,
  });
  await page.goto('/');
  await text('首页尚未发布').waitFor();
  await text('浏览已发布的文章').waitFor();
  const auth = await page.request.post('/api/v1/auth/demo', {
    data: { as: 'owner' },
    headers: { 'X-Site-Request': '1' },
  });
  assert.equal(auth.status(), 200);
  await page.reload();
  await page.getByText(/首次建站时/).waitFor();
  await click('内容工作台');
  await text('＋ 站点设置').waitFor();
  for (const s of ['＋ 赛季', '＋ 资料', '成员档案']) assert.equal(await text(s).count(), 0);
  async function publish() {
    await click('保存草稿');
    await text('草稿已保存').waitFor();
    await click('发布');
    await page.getByRole('dialog').getByRole('button', { name: '确认发布' }).click();
    await text('已发布').waitFor();
  }
  await click('＋ 站点设置');
  const title = '城市与自然观察社团 · 城市步行和影像资料项目';
  await fill('标题', title);
  await fill('公共邮箱', 'info@example.org');
  await page.getByLabel('站点标志（已获许可的图片）').waitFor();
  await publish();
  await click('全部稿件');
  await click('＋ 页面');
  await fill('标题', '欢迎来访');
  await page.getByLabel('页面位置').selectOption('home');
  assert.doesNotMatch(await page.getByLabel('页面位置').innerText(), /成员介绍|资料分享/);
  await fill('正文', '每周日相约城市步行。');
  await click('＋ 文章列表');
  assert.doesNotMatch(await page.getByLabel('文章来源').innerText(), /赛季/);
  await publish();
  const visitor = await browser.newPage({ baseURL, viewport: { width: 320, height: 780 } });
  await visitor.goto('/');
  await visitor.getByText('每周日相约城市步行。', { exact: true }).waitFor();
  assert.equal(await visitor.title(), title);
  assert.equal(await visitor.locator('header .brand').innerText(), title);
  assert.equal(await visitor.evaluate(() => document.body.scrollWidth), 320);
  await page.goto('/studio?new=season');
  await page.getByText(/不支持创建此类内容/).waitFor();
  assert.deepEqual(errors, []);
});

test('站点预设只保存草稿，已上线站点可用模板新建页面', { timeout: 60000 }, async (t) => {
  const { page, browser, baseURL, text, click, fill, errors } = await website(t, 'test', {
    members: false,
    resources: false,
    seasons: false,
  });
  const visitor = await browser.newPage({ baseURL });
  const auth = await page.request.post('/api/v1/auth/demo', {
    data: { as: 'owner' },
    headers: { 'X-Site-Request': '1' },
  });
  assert.equal(auth.status(), 200);
  async function drafts() {
    const response = await page.request.get('/api/v1/editor/documents');
    assert.equal(response.status(), 200);
    return response.json();
  }
  async function save() {
    await page.getByRole('button', { name: '保存草稿', exact: true }).click();
    await text('草稿已保存').waitFor();
  }
  async function publish() {
    await page.getByRole('button', { name: '发布', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '确认发布' }).click();
    await text('已发布').waitFor();
  }
  async function expectNoPublicHome() {
    await visitor.goto('/');
    await visitor.getByRole('heading', { name: '首页尚未发布', exact: true }).waitFor();
  }

  const before = (await drafts()).total;
  await page.goto('/studio');
  await click('站点预设');
  await click('查看「开放资料室」预设');
  await click('预填首页');
  assert.equal(await page.getByLabel('页面位置').inputValue(), 'home');
  assert.equal(await page.getByLabel('区块标题', { exact: true }).nth(1).inputValue(), '资料目录');
  assert.equal((await drafts()).total, before);
  await save();
  const homeEditor = page.url();
  const afterHome = await drafts();
  assert.equal(afterHome.total, before + 1);
  assert(afterHome.items.some((d) => d.kind === 'page' && d.title === '开放资料室' && !d.online));
  await expectNoPublicHome();

  await click('返回站点预设');
  await click('预填站点设置');
  assert.equal(await page.getByLabel('标题', { exact: true }).inputValue(), '开放资料室');
  await fill('公共邮箱', 'contact@example.org');
  await save();
  const afterSettings = await drafts();
  assert.equal(afterSettings.total, before + 2);
  assert(afterSettings.items.some((d) => d.kind === 'site' && d.title === '开放资料室' && !d.online));
  const site = await visitor.request.get('/api/v1/site');
  assert.equal(site.status(), 200);
  assert.equal((await site.json()).site, null);
  await publish();
  await expectNoPublicHome();

  await page.goto(homeEditor);
  await publish();
  await visitor.reload();
  await visitor.getByRole('heading', { name: '开放资料室', exact: true }).waitFor();

  await page.goto('/studio');
  await click('页面模板');
  assert.equal(await page.getByRole('link', { name: '站点预设', exact: true }).count(), 0);
  await click('使用「关于与参与」模板');
  assert.equal(await page.getByLabel('页面位置').inputValue(), 'custom');
  assert.equal(await page.getByLabel('标题', { exact: true }).inputValue(), '关于与参与');
  await fill('标题', '如何参与资料室');
  await save();
  const afterTemplate = await drafts();
  assert.equal(afterTemplate.total, before + 3);
  assert(afterTemplate.items.some((d) => d.kind === 'page' && d.title === '如何参与资料室' && !d.online));
  await visitor.reload();
  await visitor.getByRole('heading', { name: '开放资料室', exact: true }).waitFor();
  assert.deepEqual(errors, []);
});
