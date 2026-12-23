import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { preview } from 'vite';
import { buildApp } from '../../api/dist/app.js';

test(
  'visual rich text round-trips through draft, preview and published article',
  { timeout: 50_000 },
  async (t) => {
    const host = '127.0.0.1',
      port = 15179,
      baseURL = `http://${host}:${port}`;
    const { app } = await buildApp({
      mode: 'demo',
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
    const web = await preview({
      configFile: false,
      preview: { host, port, strictPort: true, proxy: { '/api': target } },
    });
    t.after(() => web.close());
    const browser = await chromium.launch({
      channel: process.env.BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : 'chrome'),
    });
    t.after(() => browser.close());
    const page = await browser.newPage({ baseURL, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.setDefaultTimeout(6_000);
    assert.ok(
      (
        await page.request.post('/api/v1/auth/demo', {
          data: { as: 'owner' },
          headers: { 'X-Site-Request': '1' },
        })
      ).ok(),
    );
    await page.goto('/studio?new=post');
    await page.getByLabel('标题', { exact: true }).fill('Rich article round trip');
    await page.getByLabel('文章分类').selectOption({ label: '项目笔记' });
    const editor = page.getByRole('textbox', { name: '正文', exact: true });
    await editor.focus();
    await editor.evaluate((el) => {
      const data = new DataTransfer();
      data.setData(
        'text/html',
        `
      <h2>Rich section</h2><p>Label <em>for the reader</em> <a href="https://example.org/topic"><strong>source</strong> link</a>.</p>
      <blockquote>A quotation</blockquote><ol start="4"><li>First item</li><li>Second item</li></ol>
      <p><a href="mailto:example@example.org">Unsupported URL</a><br><span data-test="dropped">Line break</span></p>
    `,
      );
      el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
    });
    assert.equal(await editor.getByRole('heading', { name: 'Rich section', level: 2 }).count(), 1);
    assert.equal(await editor.locator('em').textContent(), 'for the reader');
    assert.equal(await editor.getByRole('link', { name: 'Unsupported URL' }).count(), 0);
    assert.equal(await editor.locator('[data-test]').count(), 0);

    await editor.locator('blockquote').evaluate((node) => {
      const selection = getSelection(),
        range = document.createRange();
      range.selectNodeContents(node);
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await page.getByRole('button', { name: '粗体', exact: true }).click();
    await editor.locator('blockquote :is(b,strong)').waitFor();
    await page.getByRole('button', { name: '链接', exact: true }).click();
    await page.getByLabel('链接目标').selectOption('posts');
    await page.getByRole('button', { name: '应用链接', exact: true }).click();
    await editor.getByRole('link', { name: 'A quotation', exact: true }).waitFor();
    let releaseSave;
    const pause = new Promise((resolve) => (releaseSave = resolve));
    const saveRoute = '**/api/v1/editor/documents';
    await page.route(saveRoute, async (route) => {
      await pause;
      await route.continue();
    });
    try {
      await page.getByRole('button', { name: '保存草稿', exact: true }).click();
      await page.getByText('处理中…', { exact: true }).waitFor();
      assert.equal(await editor.isEditable(), false);
    } finally {
      releaseSave();
    }
    await page.getByText('草稿已保存', { exact: true }).waitFor();
    await page.unroute(saveRoute);
    assert.equal(await editor.isEditable(), true);
    const id = new URL(page.url()).searchParams.get('id');
    const doc = await (await page.request.get(`/api/v1/editor/documents/${id}`)).json();
    const [block] = doc.data.blocks;
    assert.equal(block.type, 'rich-text');
    assert.deepEqual(block.content[2], {
      type: 'quote',
      children: [
        { type: 'text', text: 'A quotation', marks: ['bold'], target: { type: 'collection', name: 'posts' } },
      ],
    });
    assert.equal(block.content[3].start, 4);
    assert.ok(block.content[4].children.some((node) => node.type === 'break'));
    assert.doesNotMatch(JSON.stringify(doc.data), /<h2|data-test|mailto:/);
    await page.reload();
    await editor.locator('blockquote strong').waitFor();
    await page.getByRole('button', { name: '发布预览', exact: true }).click();
    await page.locator('.review .rich-prose h2').getByText('Rich section').waitFor();
    await page.getByRole('button', { name: '发布', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '确认发布' }).click();
    const live = await page.getByText('查看线上版本', { exact: true }).getAttribute('href');
    const visitor = await browser.newPage({ baseURL });
    await visitor.goto(live);
    const body = visitor.locator('.rich-prose');
    assert.equal(await body.getByRole('link', { name: 'A quotation' }).getAttribute('href'), '/posts');
    assert.equal(
      await body.getByRole('link', { name: 'source link' }).getAttribute('href'),
      'https://example.org/topic',
    );
    assert.equal(await body.locator('ol').getAttribute('start'), '4');
    assert.deepEqual(errors, []);
  },
);
