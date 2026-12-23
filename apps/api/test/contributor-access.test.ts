import { strict as assert } from 'node:assert';
import { after, before, it } from 'node:test';
import sharp from 'sharp';
import type { Role } from '../src/core/shared.js';
import { start, text, type Harness } from './helper.js';

let h: Harness;
let contributor: string;
const article = { kind: 'post', title: 'Contributor article', blocks: [text] };
const docPath = (id: string) => `/editor/documents/${id}`;

async function setRoles(demo: string, cookie: string, roles: Role[]) {
  const { id } = await h.call('GET', '/auth/me', cookie);
  const { items } = await h.call('GET', '/admin/accounts', h.backup);
  const account = items.find((item: { id: string }) => item.id === id);
  assert.ok(account);
  const updated = await h.call('PATCH', `/admin/accounts/${id}`, h.backup, {
    expectedVersion: account.version,
    roles,
    state: 'active',
    termEnd: null,
    reason: 'Test editorial responsibilities',
  });
  assert.deepEqual(updated.roles, roles);
  return h.login(demo);
}

before(async () => {
  h = await start();
  await h.call('GET', '/editor/workspace', h.member, undefined, 403);
  await h.call('POST', '/editor/documents', h.member, article, 403);
  contributor = await setRoles('member', h.member, ['member', 'contributor']);
  assert.deepEqual((await h.call('GET', '/auth/me', contributor)).roles, ['member', 'contributor']);
});
after(async () => {
  await h?.close();
});

it('scopes the workspace, list, document, history, preview, save, and submit to server-owned articles', async () => {
  const own = await h.create({ ...article, title: 'Own draft' }, contributor);
  const other = await h.create({ ...article, title: 'Other draft' }, h.editor);
  const page = await h.create({ kind: 'page', title: 'Staff page' }, h.editor);
  const { id } = await h.call('GET', '/auth/me', contributor);
  assert.deepEqual(
    await h.ctx.db.read((tx) => tx.one('SELECT owner_id FROM post_owners WHERE doc_id=$1', [own.id])),
    { owner_id: id },
  );
  assert.equal(own.updated_by, id);
  assert.ok(!('owner_id' in own));
  await h.call('POST', '/editor/documents', contributor, { ...article, owner_id: other.updated_by }, 400);
  await h.call('POST', '/editor/documents', contributor, { kind: 'page' }, 403);
  await h.call('POST', `${docPath(own.id)}/copy`, contributor, undefined, 403);

  const desk = await h.call('GET', '/editor/workspace', contributor);
  assert.deepEqual(desk.counts, [{ kind: 'post', total: 1, drafts: 1, submitted: 0 }]);
  const templates = await h.call('GET', '/editor/templates', contributor);
  assert.deepEqual(
    templates.items.map((item: { key: string }) => item.key),
    ['post'],
  );
  const results = await h.call('GET', '/editor/documents?limit=1&state=draft', contributor);
  assert.equal(results.total, 1);
  assert.deepEqual(
    results.items.map((item: { id: string }) => item.id),
    [own.id],
  );
  assert.equal((await h.call('GET', '/editor/documents?q=Other', contributor)).total, 0);
  assert.equal((await h.call('GET', '/editor/documents?kind=page', contributor)).total, 0);
  assert.equal((await h.call('GET', '/editor/documents', h.editor)).total, 3);

  for (const doc of [other, page]) {
    for (const suffix of ['', '/history', '/history/1', '/preview?revision=1']) {
      const response = await h.call('GET', docPath(doc.id) + suffix, contributor, undefined, 404);
      assert.equal(response.error.code, 'NOT_FOUND');
    }
    await h.save(doc, article, contributor, 404);
    await h.command(doc, 'submit', contributor, {}, 404);
  }
  assert.equal((await h.call('GET', docPath(own.id), contributor)).data.title, 'Own draft');
  assert.equal((await h.call('GET', `${docPath(own.id)}/history`, contributor)).items[0].rev, 1);
  assert.equal((await h.call('GET', `${docPath(own.id)}/history/1`, contributor)).title, 'Own draft');
  assert.equal(
    (await h.call('GET', `${docPath(own.id)}/preview?revision=1`, contributor)).preview.title,
    'Own draft',
  );
});

it('keeps editors and publishers on the same draft and leaves publication to publishers', async () => {
  const category = await h.publish({ kind: 'category', title: 'Editorial review' });
  const page = await h.publish({
    kind: 'page',
    title: 'Public article collection',
    blocks: [{ type: 'posts', mode: 'assigned' }],
  });
  const created = await h.call('POST', `${docPath(page.id)}/posts`, contributor, {
    title: 'Own article for review',
    categoryId: category.id,
  });
  assert.equal(created.data.targetPageId, page.id);
  await h.command(created, 'publish', contributor, {}, 403);
  await h.command(created, 'restore', contributor, { revision: 1 }, 403);
  await h.command(created, 'lock', contributor, { reason: 'Review only' }, 403);
  await h.command(created, 'unlock', contributor, { reason: 'Review only' }, 403);
  await h.command(created, 'withdraw', contributor, { reason: 'Review only' }, 403);
  await h.command(created, 'return', contributor, { reason: 'Review only' }, 403);
  await h.command(created, 'discard', contributor, {}, 403);

  const submitted = await h.command(created, 'submit', contributor, {}, 200, 'contributor-review');
  assert.equal(submitted.review, 'submitted');
  assert.equal(
    (await h.command(created, 'submit', contributor, {}, 200, 'contributor-review')).replayed,
    true,
  );
  const queue = await h.call('GET', '/editor/documents?state=submitted', h.publisher);
  assert.ok(queue.items.some((item: { id: string }) => item.id === created.id));
  const returned = await h.command(submitted, 'return', h.publisher, { reason: 'Expand the text' });
  assert.equal((await h.call('GET', docPath(created.id), contributor)).feedback, 'Expand the text');
  const revised = await h.save(returned, { ...created.data, blocks: [text] }, h.editor);
  assert.notEqual(revised.updated_by, created.updated_by);
  assert.equal((await h.call('GET', docPath(created.id), contributor)).version, revised.version);
  await h.save(returned, revised.data, contributor, 409);
  const next = await h.save(revised, { ...revised.data, title: 'Revised article' }, contributor);
  const released = await h.command(await h.command(next, 'submit', contributor), 'publish', h.publisher);
  assert.equal((await h.call('GET', `/posts/${created.id}`)).title, 'Revised article');
  const pending = await h.save(released, { ...next.data, title: 'Next edition' }, contributor);
  const preview = await h.call('GET', `${docPath(pending.id)}/preview`, contributor);
  assert.equal(preview.preview.title, 'Next edition');
  assert.ok(preview.changedFields.includes('title'));
  assert.equal((await h.call('GET', `/posts/${created.id}`)).title, 'Revised article');
});

it('allows reviewer attachments to be retained without granting private media access', async () => {
  const png = await sharp({ create: { width: 12, height: 12, channels: 3, background: '#346' } })
    .png()
    .toBuffer();
  const asset = await h.upload('editorial-image.png', png);
  const data = {
    ...article,
    coverId: asset.id,
    blocks: [{ ...text, hidden: true, image: { assetId: asset.id } }],
  };
  await h.call('POST', '/editor/documents', contributor, data, 403);
  const own = await h.create(article, contributor);
  // Even an attachment in a hidden block is a reference.
  const { coverId: _unused, ...blockOnly } = data;
  await h.save(own, blockOnly, contributor, 403);
  const staffDraft = await h.save(own, data, h.editor);
  const info = await h.call('GET', docPath(own.id), contributor);
  assert.equal(info.data.coverId, asset.id);
  const changed = await h.save(
    staffDraft,
    { ...info.data, title: 'Text with an editorial image' },
    contributor,
  );
  assert.equal(changed.data.coverId, asset.id);
  const staffView = await h.call('GET', `${docPath(own.id)}/preview`, h.editor);
  assert.match(JSON.stringify(staffView.preview), /\/editor\/assets\//);
  const ownView = await h.call('GET', `${docPath(own.id)}/preview`, contributor);
  assert.equal(ownView.preview.title, changed.data.title);
  assert.ok(!JSON.stringify(ownView.preview).includes('/editor/assets/'));
  for (const url of [
    '/editor/assets',
    `/editor/assets/${asset.id}`,
    `/editor/assets/${asset.id}/preview/web`,
  ]) {
    await h.call('GET', url, contributor, undefined, 403);
  }
  await h.call('POST', '/editor/assets', contributor, undefined, 403);
});

it('rechecks current scope before replaying a command after an editor becomes a contributor', async () => {
  const other = await h.create(article, h.publisher);
  let own = await h.create(article, h.editor);
  for (let i = 0; i < 20; i++)
    own = await h.save(own, { ...own.data, title: `Reviewer edit ${i}` }, h.publisher);
  await h.call('GET', `${docPath(own.id)}/history/1`, h.publisher, undefined, 404);
  await h.command(other, 'submit', h.editor, {}, 200, 'editor-submission');
  const formerEditor = await setRoles('editor', h.editor, ['contributor']);
  await h.command(other, 'submit', formerEditor, {}, 404, 'editor-submission');
  await h.call('GET', docPath(other.id), formerEditor, undefined, 404);
  assert.equal((await h.call('GET', docPath(own.id), formerEditor)).id, own.id);
  await h.call('GET', docPath(own.id), contributor, undefined, 404);
});
