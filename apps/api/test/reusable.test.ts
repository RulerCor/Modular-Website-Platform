import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import sharp from 'sharp';
import { start } from './helper.js';

const body = { type: 'text', body: '正文' };

test('公共渠道只读已发布设置，获准二维码可在页脚与页面复用，撤销后移除', async (t) => {
  const h = await start();
  t.after(h.close);
  await h.publish({ kind: 'page', slot: 'join', title: '加入', blocks: [body, { type: 'channels' }] });
  const asset = await h.upload(
    'channel.png',
    await sharp({ create: { width: 33, height: 33, channels: 3, background: 'white' } })
      .png()
      .toBuffer(),
  );
  await h.approve(asset.id, ['site']);
  const channel = { id: crypto.randomUUID(), label: '关注我们', qrId: asset.id, footer: true };
  const blank = {
    kind: 'site',
    title: '刊物',
    contact: 'club@example.org',
    channels: [{ id: crypto.randomUUID(), label: '预留' }],
  };
  const old = await h.publish(blank);
  assert.deepEqual((await h.call('GET', '/site')).site.channels, []);
  const draft = await h.save(old, { ...blank, channels: [...blank.channels, channel] });
  assert.deepEqual((await h.call('GET', '/site')).site.channels, []);
  const live = await h.command(draft, 'publish');
  const channelFrom = async (path: string) =>
    path === '/site'
      ? (await h.call('GET', path)).site.channels[0]
      : (await h.call('GET', path)).blocks.find((b: { type: string }) => b.type === 'channels')?.channels[0];
  const current = await channelFrom('/site');
  assert.equal(current.label, '关注我们');
  assert.equal(current.footer, true);
  assert.equal(current.qr.alt, '关注我们二维码');
  assert.deepEqual(await channelFrom('/resolve?path=/join'), current);
  assert.equal((await h.app.inject({ url: current.qr.url })).statusCode, 200);

  await h.call('PUT', `/editor/assets/${asset.id}/permission`, h.publisher, {
    action: 'revoke',
    expectedVersion: 2,
    reason: '替换公开二维码',
  });
  assert.equal(await channelFrom('/site'), undefined);
  assert.equal(await channelFrom('/resolve?path=/join'), undefined);
  assert.equal((await h.app.inject({ url: current.qr.url })).statusCode, 404);

  const next = await h.save(live, {
    ...blank,
    channels: [{ ...channel, qrId: undefined, email: 'hello@example.org' }],
  });
  await h.command(next, 'publish');
  assert.equal((await channelFrom('/resolve?path=/join')).link.href, 'mailto:hello@example.org');
});

test('合集按编辑指定的顺序展示已发布内容，撤稿自动从合集移除', async (t) => {
  const h = await start();
  t.after(h.close);
  const category = await h.publish({ kind: 'category', title: '刊物' });
  const post = await h.publish({ kind: 'post', title: '文章一', categoryId: category.id, blocks: [body] });
  const page = await h.publish({ kind: 'page', title: '导读', blocks: [body] });
  const target = {
    kind: 'page',
    title: '第一期',
    slot: 'custom',
    slug: 'issue-01',
    blocks: [{ type: 'collection', heading: '本期内容', ids: [page.id, post.id] }],
  };
  await h.publish(target);
  async function items() {
    const result = await h.call('GET', '/resolve?path=/p/issue-01');
    return result.blocks[0].items.map((x: { id: string }) => x.id);
  }
  assert.deepEqual(await items(), [page.id, post.id]);
  await h.command(page, 'withdraw', h.publisher, { reason: '导读更新' });
  assert.deepEqual(await items(), [post.id]);
});

test('限时渠道在截止瞬间停止跳转，特定渠道区块不回退为全部渠道', async (t) => {
  const h = await start();
  t.after(h.close);
  const id = crypto.randomUUID();
  const action = await h.publish({
    kind: 'action',
    title: '本期报名',
    url: 'https://example.org/signup',
    enabled: true,
    closedText: '报名已结束',
    startsAt: new Date(+h.ctx.now() + 1000).toISOString(),
    endsAt: new Date(+h.ctx.now() + 2000).toISOString(),
  });
  await h.publish({
    kind: 'site',
    title: '刊物',
    contact: 'club@example.org',
    channels: [
      { id, label: '报名', target: { type: 'action', id: action.id }, footer: true },
      { id: crypto.randomUUID(), label: '联系编辑部', email: 'contact@example.org', footer: true },
    ],
  });
  await h.publish({
    kind: 'page',
    slot: 'join',
    title: '加入',
    blocks: [body, { type: 'channels', channelIds: [id] }],
  });
  async function selected() {
    return (await h.call('GET', '/resolve?path=/join')).blocks[1]?.channels;
  }
  assert.equal((await selected())[0].link.status, 'upcoming');
  h.move(1000);
  const open = await selected();
  assert.equal(open.length, 1);
  assert.equal(open[0].link.status, 'open');
  assert.equal((await h.app.inject(open[0].link.href)).headers.location, 'https://example.org/signup');
  h.move(1000);
  const closed = await selected();
  assert.equal(closed[0].link.status, 'ended');
  assert.equal(closed[0].link.href, null);
  assert.equal((await h.app.inject(open[0].link.href)).statusCode, 410);
  await h.command(action, 'withdraw', h.publisher, { reason: '取消活动' });
  assert.equal(await selected(), undefined);
  assert.deepEqual(
    (await h.call('GET', '/site')).site.channels.map((c: { label: string }) => c.label),
    ['联系编辑部'],
  );
});
