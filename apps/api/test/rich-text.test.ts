import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import sharp from 'sharp';
import { draft } from '../src/editor/model.js';
import { start, text } from './helper.js';

const run = (text: string) => ({ type: 'text', text });

test('rich text validates a small closed tree and leaves legacy text drafts unchanged', () => {
  const parse = (content: unknown) =>
    draft.safeParse({ kind: 'post', blocks: [{ type: 'rich-text', content }] });
  const paragraph = (...children: unknown[]) => ({ type: 'paragraph', children });
  assert.ok(parse([paragraph(run('<not markup>'))]).success);
  for (const value of [
    '<p>Raw HTML</p>',
    [paragraph({ ...run('no raw attribute'), html: '<b>markup</b>' })],
    [paragraph({ ...run('no executable link'), target: { type: 'external', url: 'javascript:void(0)' } })],
    [paragraph({ ...run('no inline asset'), assetId: crypto.randomUUID() })],
    [paragraph({ ...run('no unknown mark'), marks: ['green'] })],
    [paragraph(run('a'.repeat(20000)), run('b'.repeat(20001)))],
    [{ type: 'list', ordered: false, items: [[paragraph(run('not recursive'))]] }],
  ])
    assert.equal(parse(value).success, false);
  const legacy = draft.parse({ kind: 'post', blocks: [text] });
  assert.ok(
    legacy.kind === 'post' && legacy.blocks[0]?.type === 'text' && legacy.blocks[0].body === text.body,
  );
});

test('rich text uses publication, preview, search, withdrawal and asset scope rules', async (t) => {
  const h = await start();
  t.after(() => h.close());
  const related = await h.publish({
    kind: 'page',
    title: 'Destination',
    slug: 'destination',
    blocks: [text],
  });
  const asset = await h.upload(
    'demo.png',
    await sharp({ create: { width: 20, height: 20, channels: 3, background: '#3388aa' } })
      .png()
      .toBuffer(),
  );
  await h.approve(asset.id, ['post']);
  const block = {
    type: 'rich-text',
    image: { assetId: asset.id, caption: 'Photo caption' },
    content: [
      { type: 'heading', level: 2, children: [run('Field notes')] },
      { type: 'quote', children: [run('searchable '), { ...run('formatted quote'), marks: ['italic'] }] },
      {
        type: 'list',
        ordered: true,
        start: 4,
        items: [
          [
            { ...run('read more'), marks: ['bold'], target: { type: 'internal', id: related.id } },
            { type: 'break' },
            { ...run('external'), target: { type: 'external', url: 'https://example.org/notes' } },
          ],
        ],
      },
    ],
  };
  const category = await h.publish({ kind: 'category', title: 'Reports' });
  const data = {
    kind: 'post',
    categoryId: category.id,
    title: 'A report',
    slug: 'field-report',
    blocks: [
      block,
      { type: 'rich-text', hidden: true, content: [{ type: 'paragraph', children: [run('not indexed')] }] },
    ],
  };
  const doc = await h.create(data);
  const preview = await h.call('GET', `/editor/documents/${doc.id}/preview`, h.editor);
  assert.deepEqual(preview.errors, []);
  assert.equal(preview.preview.blocks.length, 1);
  assert.equal(preview.preview.blocks[0].image.url, `/api/v1/editor/assets/${asset.id}/preview/web`);
  assert.equal(preview.preview.blocks[0].image.alt, '作品图');
  assert.equal((await h.http('GET', `/media/${asset.id}/web`)).statusCode, 404);

  const live = await h.command(doc, 'publish');
  const detail = await h.call('GET', `/posts/${live.id}`);
  assert.equal(detail.summary, 'Field notes\nsearchable formatted quote\nread more\nexternal');
  assert.equal(detail.blocks[0].image.url, `/api/v1/media/${asset.id}/web`);
  assert.equal(detail.blocks[0].image.caption, 'Photo caption');
  assert.deepEqual(detail.blocks[0].content[2].items[0], [
    { type: 'text', text: 'read more', marks: ['bold'], href: '/p/destination' },
    { type: 'break' },
    { type: 'text', text: 'external', href: 'https://example.org/notes' },
  ]);
  assert.equal((await h.http('GET', `/media/${asset.id}/web`)).statusCode, 200);
  const search = (q: string) => h.call('GET', `/search?q=${encodeURIComponent(q)}`);
  assert.equal((await search('SEARCHABLE FORMATTED')).items[0].id, doc.id);
  assert.equal((await search('not indexed')).total, 0);
  assert.equal((await search('example.org')).total, 0);

  await h.command(related, 'withdraw', h.publisher, { reason: 'Removed destination' });
  const after = await h.call('GET', `/posts/${live.id}`);
  assert.deepEqual(after.blocks[0].content[2].items[0][0], {
    type: 'text',
    text: 'read more',
    marks: ['bold'],
  });
  const withdrawn = await h.command(live, 'withdraw', h.publisher, { reason: 'Retract report' });
  assert.equal((await h.http('GET', `/media/${asset.id}/web`)).statusCode, 404);
  assert.equal((await search('searchable formatted')).total, 0);
  const empty = await h.save(withdrawn, {
    ...data,
    blocks: [{ type: 'rich-text', content: [{ type: 'paragraph', children: [run(' ')] }] }],
  });
  const emptyPreview = await h.call('GET', `/editor/documents/${empty.id}/preview`, h.editor);
  assert.ok(emptyPreview.errors.some((issue: { field: string }) => issue.field === 'blocks.0'));
});
