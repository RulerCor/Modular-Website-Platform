import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { preview } from 'vite';
import { buildApp } from '../../api/dist/app.js';

const host = '127.0.0.1';
const port = 15182;
const baseURL = `http://${host}:${port}`;
const body = { type: 'text', body: '原有公开内容。' };
const write = { 'X-Site-Request': '1' };

async function request(page, method, path, data) {
  const reply = await page.request.fetch('/api/v1' + path, { method, headers: write, data });
  assert.ok(reply.ok(), `${method} ${path}: ${reply.status()} ${await reply.text()}`);
  return reply.json();
}
async function publish(page, data) {
  const draft = await request(page, 'POST', '/editor/documents', data);
  return request(page, 'POST', `/editor/documents/${draft.id}/commands`, {
    action: 'publish',
    expectedVersion: draft.version,
  });
}
async function saveAndPublish(page) {
  await page.getByRole('button', { name: '保存草稿', exact: true }).click();
  await page.getByText('草稿已保存', { exact: true }).waitFor();
  await page.getByRole('button', { name: '发布', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '确认发布', exact: true }).click();
  await page.getByText('已发布', { exact: true }).waitFor();
}

test('发布员配置可复用公共渠道和合集；投稿人独立发起送审', { timeout: 85000 }, async (t) => {
  const { app } = await buildApp({
    mode: 'test',
    host,
    port: 0,
    webOrigin: baseURL,
    apiOrigin: 'http://127.0.0.1',
    database: 'memory://',
    features: { members: false, resources: false, seasons: false },
    oidc: [],
    owners: [],
  });
  t.after(() => app.close());
  const target = await app.listen({ host, port: 0 });
  const vite = await preview({
    configFile: false,
    preview: { host, port, strictPort: true, proxy: { '/api': target } },
  });
  t.after(() => vite.close());
  const browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : 'chrome'),
  });
  t.after(() => browser.close());
  const editor = await browser.newPage({ baseURL, reducedMotion: 'reduce' });
  const author = await browser.newPage({ baseURL, reducedMotion: 'reduce' });
  const guest = await browser.newPage({
    baseURL,
    viewport: { width: 390, height: 850 },
    reducedMotion: 'reduce',
  });
  const errors = [];
  for (const page of [editor, author, guest]) {
    page.setDefaultTimeout(6500);
    page.on('pageerror', (error) => errors.push(error.message));
  }
  await request(editor, 'POST', '/auth/demo', { as: 'owner' });
  await editor.goto('/studio?checks=1');
  await editor.getByText('待上线：请发布首页。', { exact: true }).waitFor();
  const category = await publish(editor, { kind: 'category', title: '作品' });
  const guide = await publish(editor, { kind: 'page', title: '阅读指南', blocks: [body] });
  const post = await publish(editor, {
    kind: 'post',
    title: '本期作品',
    categoryId: category.id,
    blocks: [body],
  });
  await publish(editor, { kind: 'page', title: '首页', slot: 'home', blocks: [body] });

  await editor.goto('/studio?new=site');
  await editor.getByLabel('标题', { exact: true }).fill('示例刊物');
  await editor.getByLabel('公共邮箱', { exact: true }).fill('club@example.org');
  const addChannel = editor.getByRole('button', { name: '＋ 新增渠道', exact: true });
  await addChannel.click();
  await editor.getByLabel('渠道名称').first().fill('编辑部邮箱');
  await editor.getByLabel('入口类型').first().selectOption('email');
  await editor.getByLabel('公开邮箱', { exact: true }).fill('hello@example.org');
  await editor.getByLabel('在全站页脚显示').first().check();
  await addChannel.click();
  await editor.getByLabel('渠道名称').last().fill('待补二维码');
  await editor.getByLabel('在全站页脚显示').last().check();
  await saveAndPublish(editor);

  await editor.goto('/studio?new=page');
  await editor.getByLabel('标题', { exact: true }).fill('首期合集');
  await editor.getByRole('textbox', { name: '正文', exact: true }).fill('一期的导读和作品。');
  await editor.getByRole('button', { name: '＋ 有序合集', exact: true }).click();
  const addItem = editor.getByLabel('添加已发布的页面、文章或公开资料');
  await addItem.selectOption(guide.id);
  await addItem.selectOption(post.id);
  await editor.getByRole('button', { name: '上移 本期作品', exact: true }).click();
  await editor.getByRole('button', { name: '＋ 公共渠道', exact: true }).click();
  await editor.getByLabel('选择要显示的已发布渠道').selectOption({ label: '编辑部邮箱' });
  await saveAndPublish(editor);
  const href = await editor.getByText('查看线上版本', { exact: true }).getAttribute('href');
  await guest.goto(href);
  const publicList = guest.locator('.reusable-collection li a');
  await publicList.first().waitFor();
  assert.deepEqual(await publicList.allTextContents(), ['本期作品', '阅读指南']);
  assert.equal(
    await guest.locator('main').getByRole('link', { name: '编辑部邮箱' }).getAttribute('href'),
    'mailto:hello@example.org',
  );
  assert.equal(await guest.locator('footer').getByRole('link', { name: '编辑部邮箱' }).count(), 1);
  assert.equal(await guest.getByText('待补二维码').count(), 0);
  assert.equal(await guest.evaluate(() => document.body.scrollWidth), 390);

  await request(author, 'POST', '/auth/demo', { as: 'member' });
  const user = await request(author, 'GET', '/auth/me');
  const accounts = await request(editor, 'GET', '/admin/accounts');
  const member = accounts.items.find((item) => item.id === user.id);
  await request(editor, 'PATCH', `/admin/accounts/${user.id}`, {
    expectedVersion: member.version,
    roles: ['member', 'contributor'],
    state: 'active',
    termEnd: null,
    reason: '启用投稿练习',
  });
  await request(author, 'POST', '/auth/demo', { as: 'member' });
  await author.goto('/studio');
  await author.getByRole('heading', { name: '内容工作台', exact: true }).waitFor();
  assert.equal(await author.getByText('本期作品', { exact: true }).count(), 0);
  assert.equal(await author.getByRole('link', { name: '素材库', exact: true }).count(), 0);
  assert.equal(await author.getByRole('link', { name: '＋ 页面', exact: true }).count(), 0);
  assert.equal(await author.getByRole('link', { name: '上线检查', exact: true }).count(), 0);
  await author.getByRole('link', { name: '＋ 文章', exact: true }).click();
  await author.getByLabel('标题', { exact: true }).fill('我的投稿练习');
  await author.getByLabel('文章分类').selectOption(category.id);
  await author.getByRole('textbox', { name: '正文', exact: true }).fill('独立撰写的投稿内容。');
  await author.getByRole('button', { name: '保存草稿', exact: true }).click();
  await author.getByText('草稿已保存', { exact: true }).waitFor();
  await author.getByRole('button', { name: '送审', exact: true }).click();
  await author.getByText('已送审', { exact: true }).waitFor();
  assert.equal(await author.getByRole('button', { name: '发布', exact: true }).count(), 0);
  assert.deepEqual(errors, []);
});
