import { after, before, describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import sharp from 'sharp';
import { start, season, text, type Harness } from './helper.js';

let h: Harness;
before(async () => {
  h = await start({ pg: 'DATABASE' });
});
after(async () => {
  await h?.close();
});

describe('独立服务与站点配置', () => {
  it('就绪、OpenAPI 和匿名边界', async () => {
    assert.equal((await h.app.inject('/health/ready')).json().ready, true);
    const spec = (await h.app.inject('/openapi.json')).json();
    assert.ok(spec.paths['/api/v1/resources']);
    assert.ok(spec.paths['/api/v1/archive/members']);
    assert.equal(spec.paths['/api/v1/auth/demo'], undefined);
    await h.call('GET', '/editor/documents', undefined, undefined, 401);
    assert.equal(
      (
        await h.app.inject({
          method: 'POST',
          url: '/api/v1/auth/logout',
          headers: { origin: 'https://other.invalid' },
        })
      ).statusCode,
      403,
    );
    await h.call('POST', '/editor/documents', h.editor, { kind: 'site', title: '不应公开' }, 403);
  });
  it('不同配置独立发布；未发邮箱不泄露，导航引用撤销后过滤', async () => {
    const site = await h.publish({ kind: 'site', title: '合成站点', contact: 'old@example.org' });
    await h.save(site, { kind: 'site', title: '合成站点', contact: 'new@example.org' });
    const target = await h.publish({ kind: 'page', title: '关于', slot: 'about', blocks: [text] });
    await h.publish({
      kind: 'menu',
      header: [{ label: '关于', target: { type: 'internal', id: target.id } }],
    });
    const current = await h.call('GET', '/site');
    assert.equal(current.site.contact, 'old@example.org');
    assert.equal(current.navigation.header[0].target.href, '/about');
    await h.command(target, 'withdraw', h.publisher, { reason: '活动结束' });
    assert.equal((await h.call('GET', '/site')).navigation.header.length, 0);
  });
});

describe('内容工作流', () => {
  it('在指定页面发稿、送审、退回、对比、再发布，单次写入更新各入口', async () => {
    const category = await h.publish({ kind: 'category', title: '机器人' });
    const page = await h.publish({
      kind: 'page',
      slug: 'club-day',
      title: '活动日',
      blocks: [{ type: 'posts', mode: 'assigned' }],
    });
    const draft = await h.call('POST', `/editor/documents/${page.id}/posts`, h.editor, {
      title: '稿件',
      categoryId: category.id,
    });
    assert.equal(draft.data.blocks[0].type, 'rich-text');
    assert.deepEqual(draft.data.blocks[0].content, []);
    const data = {
      ...draft.data,
      slug: 'drive',
      blocks: [text, { type: 'text', body: '不能泄露的隐藏内容', hidden: true }],
    };
    const v = await h.save(draft, data, h.editor);
    assert.equal((await h.http('GET', '/resolve?path=/posts/drive')).statusCode, 404);
    await h.command(v, 'publish', h.editor, {}, 403);
    const submit = await h.command(v, 'submit', h.editor);
    const back = await h.command(submit, 'return', h.publisher, { reason: '补上图注' });
    const updated = await h.save(back, { ...data, title: '最终稿' }, h.editor);
    const preview = await h.call('GET', `/editor/documents/${v.id}/preview`, h.editor);
    assert.equal(preview.preview.title, '最终稿');
    assert.equal(preview.errors.length, 0);
    const live = await h.command(updated, 'publish', h.publisher, {}, 200, 'release-drive');
    const published = await h.call('GET', '/resolve?path=/posts/drive');
    assert.equal(published.title, '最终稿');
    assert.ok(!JSON.stringify(published).includes('隐藏内容'));
    const block = (await h.call('GET', `/pages/${page.id}`)).blocks[0];
    assert.equal(block.items[0].id, draft.id);
    const change = await h.save(live, { ...data, title: '尚未公开的修改' }, h.editor);
    await h.save(live, data, h.editor, 409);
    assert.equal((await h.call('GET', '/posts/' + draft.id)).title, '最终稿');
    assert.equal((await h.call('GET', '/search?q=' + encodeURIComponent('尚未公开'))).total, 0);
    const frozen = await h.command(change, 'lock', h.backup, { reason: '用途复核' });
    assert.equal((await h.command(updated, 'publish', h.publisher, {}, 200, 'release-drive')).replayed, true);
    await h.command(frozen, 'publish', h.publisher, {}, 409);
    const unlocked = await h.command(frozen, 'unlock', h.backup, { reason: '已确认' });
    await h.call('GET', '/posts/' + draft.id, undefined, undefined, 404);
    const restored = await h.command(unlocked, 'restore', h.publisher, { revision: live.released });
    assert.equal(restored.state, 'withdrawn');
    await h.command(restored, 'publish', h.publisher);
    assert.equal((await h.call('GET', '/posts/' + draft.id)).publishedAt, published.publishedAt);
    assert.equal(
      (await h.call('GET', `/posts?categoryId=${category.id}&targetPageId=${page.id}`)).items[0].title,
      '最终稿',
    );
  });
  it('并发自动保存只有一个成功；改址保留所有旧路径，撤稿全部失效', async () => {
    const data = { kind: 'page', title: '公告', slug: 'news-a', blocks: [text] };
    let live = await h.publish(data);
    const saves = await Promise.all(
      [1, 2].map((i) =>
        h.http('PUT', '/editor/documents/' + live.id, h.editor, {
          expectedVersion: live.version,
          data: { ...data, title: '标题' + i, slug: 'news-b' },
        }),
      ),
    );
    assert.deepEqual(saves.map((s) => s.statusCode).sort(), [200, 409]);
    live = await h.command(saves.find((s) => s.statusCode === 200)!.json(), 'publish');
    live = await h.command(await h.save(live, { ...data, slug: 'news-c' }), 'publish');
    for (const path of ['news-a', 'news-b'])
      assert.equal(
        (await h.call('GET', '/resolve?path=/p/' + path, undefined, undefined, 301)).redirect,
        '/p/news-c',
      );
    await h.command(live, 'withdraw', h.publisher, { reason: '公告结束' });
    for (const path of ['news-a', 'news-b', 'news-c'])
      assert.equal((await h.http('GET', '/resolve?path=/p/' + path)).statusCode, 404);
    await h.command(await h.create(data), 'publish', h.publisher, {}, 422);
  });
  it('草稿允许不完整，发布精确定位问题，冻结仅阻止公开', async () => {
    const draft = await h.create({ kind: 'post' });
    const errors = (await h.command(draft, 'publish', h.owner, {}, 422)).error.fields;
    assert.ok(errors.some((x: { field: string }) => x.field === 'categoryId'));
    await h.call('PUT', '/admin/freeze', h.backup, { frozen: true, reason: '交接' });
    const d = await h.create({ kind: 'page', title: '暂停测试', blocks: [text] });
    await h.command(d, 'publish', h.publisher, {}, 422);
    await h.call('PUT', '/admin/freeze', h.backup, { frozen: false, reason: '恢复' });
    await h.command(d, 'publish', h.publisher);
  });
  it('赛季切换与往季归属独立，模拟预览不修改线上', async () => {
    const s1 = await h.publish(season('s1')),
      s2 = await h.publish(season('s2'));
    const swap = (id: string | null, v: number, status = 200) =>
      h.call('PUT', '/editor/current-season', h.publisher, { seasonId: id, expectedVersion: v }, status);
    await swap(s1.id, 0);
    assert.equal((await h.call('GET', '/site')).currentSeason.id, s1.id);
    await h.call('GET', `/editor/documents/${s2.id}/preview?asCurrent=true`, h.editor);
    assert.equal((await h.call('GET', '/site')).currentSeason.id, s1.id);
    await h.command(s1, 'withdraw', h.publisher, { reason: '已有新季' }, 409);
    await swap(s2.id, 1);
    await swap(s1.id, 1, 409);
    assert.equal((await h.call('GET', '/seasons')).items[0].id, s2.id);
    assert.equal((await h.call('GET', '/resolve?path=/seasons/s1')).current, false);
    await h.command(s2, 'lock', h.backup, { reason: '紧急停用' });
    assert.equal((await h.call('GET', '/site')).currentSeason, null);
  });
  it('限时链接在服务器按截止瞬间关闭，旧页面无需重新发布', async () => {
    const d = await h.publish({
      kind: 'action',
      title: '报名',
      enabled: true,
      purpose: 'join',
      url: 'https://example.org/join',
      endsAt: new Date(+h.ctx.now() + 30000).toISOString(),
    });
    const route = '/actions/' + d.id + '/follow';
    assert.equal((await h.http('GET', route)).statusCode, 302);
    h.move(30000);
    assert.equal((await h.http('GET', route)).statusCode, 410);
  });
});

describe('内部队员档案与实名授权', () => {
  it('在队和往届成员均可入库；重复编号整批拒绝，不产生登录权限或公开介绍', async () => {
    const x = { name: '合成称呼', code: 'DEMO10', standing: 'alumni', skills: ['编程'] };
    await h.call(
      'POST',
      '/archive/import',
      h.archivist,
      { records: [x, { ...x, code: 'demo10' }], dryRun: false },
      409,
    );
    assert.equal((await h.call('GET', '/archive/members', h.archivist)).total, 0);
    assert.equal((await h.call('POST', '/archive/import', h.archivist, { records: [x] })).created, 0);
    await h.call('POST', '/archive/import', h.archivist, { records: [x], dryRun: false });
    assert.equal((await h.call('GET', '/archive/members?standing=alumni', h.archivist)).total, 1);
    await h.call('GET', '/archive/members', h.editor, undefined, 403);
    await h.call('GET', '/archive/members', h.backup, undefined, 403);
    assert.equal((await h.call('GET', '/members')).total, 0);
  });
  it('仅获准的特定简介版本可公开，改版与恢复不能继承许可，过期立即过滤', async () => {
    const person = await h.call('POST', '/archive/members', h.archivist, {
      code: 'RR01',
      name: '私有称呼',
      notes: '不应外泄的记录',
    });
    const path = '/archive/members/' + person.id,
      profile = { kind: 'profile', title: '队员甲', role: '机械', summary: '公开的简介', skills: ['装配'] };
    const d = await h.call('POST', path + '/profile', h.archivist, profile);
    await h.command(d, 'publish', h.publisher, {}, 422);
    const grant = (rev: number) =>
      h.call('PUT', path + '/consent', h.archivist, {
        action: 'grant',
        revision: rev,
        evidence: 'test-form-1',
        expiresAt: new Date(+h.ctx.now() + 360000).toISOString(),
      });
    await grant(1);
    const live = await h.command(d, 'publish', h.publisher);
    const listed = await h.call('GET', '/members');
    assert.equal(listed.total, 1);
    for (const word of ['私有称呼', '不应外泄', 'RR01', person.id, 'test-form-1'])
      assert.ok(!JSON.stringify(listed).includes(word));
    const revised = await h.save(live, { ...profile, title: '新公开名' }, h.archivist);
    await h.command(revised, 'publish', h.publisher, {}, 422);
    assert.equal((await h.call('GET', '/members/' + live.id)).title, '队员甲');
    h.move(360000);
    await h.call('GET', '/members/' + live.id, undefined, undefined, 404);
    await grant(revised.draft);
    await h.command(revised, 'publish', h.publisher);
    await h.call('PUT', path + '/consent', h.archivist, { action: 'revoke', reason: '授权终止' });
    assert.equal((await h.call('GET', '/members')).total, 0);
    assert.ok(!(await h.call('GET', '/sitemap')).urls.some((u: { path: string }) => u.path === live.path));
  });
});

describe('媒体和资料库', () => {
  it('拒绝无效文件；待核图不可见，元数据清理、跨页授权、停用和恢复', async () => {
    await h.upload('bad.png', Buffer.from('不是图片'), 422);
    const sample = await sharp({ create: { width: 32, height: 24, channels: 3, background: 'green' } })
      .withExif({ IFD0: { Artist: 'fixture' } })
      .jpeg()
      .toBuffer();
    const asset = await h.upload('test.jpg', sample);
    const page = {
      kind: 'page',
      title: '样图',
      blocks: [text, { type: 'gallery', images: [{ assetId: asset.id, caption: '合成图片' }] }],
    };
    const d = await h.create(page, h.editor),
      image = `/media/${asset.id}/thumb`;
    await h.command(d, 'publish', h.publisher, {}, 422);
    await h.call('GET', image, undefined, undefined, 404);
    await h.approve(asset.id, ['page']);
    await h.call('GET', image, undefined, undefined, 404);
    const published = await h.command(d, 'publish', h.publisher);
    await h.publish({ ...page, title: '复用' });
    const img = await h.http('GET', image);
    assert.equal(img.statusCode, 200);
    const metadata = await sharp(img.rawPayload).metadata();
    assert.equal(metadata.exif, undefined);
    assert.equal(metadata.format, 'webp');
    const usages = await h.call('GET', `/editor/assets/${asset.id}/usage`, h.publisher);
    assert.equal(usages.items.length, 2);
    await h.call('PUT', `/editor/assets/${asset.id}/permission`, h.backup, {
      action: 'revoke',
      expectedVersion: 2,
      reason: '停止公开',
    });
    await h.call('GET', image, undefined, undefined, 404);
    assert.equal((await h.call('GET', '/pages/' + published.id)).blocks.length, 1);
    const restored = await h.command(published, 'restore', h.publisher, { revision: 1 });
    await h.command(restored, 'publish', h.publisher, {}, 422);
  });
  it('队内默认资料不可匿名检索或下载，升级到公开需重新核实文件用途', async () => {
    const file = await h.upload('example.md', Buffer.from('# Guide 8347'));
    await h.approve(file.id, ['file-team']);
    const data = {
      kind: 'resource',
      title: '内部资料',
      category: '手册',
      tags: ['组队'],
      license: '仅限队内',
      credit: '合成数据',
      versionLabel: 'v1',
      source: { type: 'file', assetId: file.id },
    };
    const doc = await h.publish(data);
    const path = `/resources/${doc.id}/download`;
    assert.equal((await h.call('GET', '/resources')).total, 0);
    await h.call('GET', path, undefined, undefined, 404);
    await h.call('GET', '/resolve?path=' + doc.path, undefined, undefined, 404);
    assert.equal((await h.call('GET', '/team/resources', h.member)).total, 1);
    assert.equal((await h.http('GET', path, h.member)).body, '# Guide 8347');
    const updated = await h.save(doc, {
      ...data,
      title: '公开指南',
      license: 'CC BY 4.0',
      visibility: 'public',
    });
    await h.command(updated, 'publish', h.publisher, {}, 422);
    await h.call('PUT', `/editor/assets/${file.id}/permission`, h.publisher, {
      action: 'approve',
      scopes: ['file-public', 'file-team'],
      credit: '演示',
      reviewed: true,
      expectedVersion: 2,
      evidence: 'test-license',
      expiresAt: new Date(+h.ctx.now() + 60000).toISOString(),
    });
    await h.command(updated, 'publish', h.publisher);
    const list = await h.call('GET', '/resources?tag=' + encodeURIComponent('组队'));
    assert.equal(list.total, 1);
    assert.equal(list.items[0].file.sha256, file.sha256);
    const fileGet = await h.http('GET', path);
    assert.equal(fileGet.body, '# Guide 8347');
    assert.match(fileGet.headers['content-disposition'] as string, /attachment/);
    h.move(60000);
    await h.call('GET', path, undefined, undefined, 404);
    assert.equal((await h.call('GET', '/resources')).total, 0);
  });
  it('资料可用公开外链且只跳转到核准目标，撤回后失效', async () => {
    const item = await h.publish({
      kind: 'resource',
      title: '手册',
      category: '参考',
      versionLabel: 'v1',
      license: '来源网站许可',
      credit: '样例',
      visibility: 'public',
      source: { type: 'external', url: 'https://example.org/test' },
    });
    const path = '/resources/' + item.id + '/download';
    assert.equal((await h.http('GET', path)).headers.location, 'https://example.org/test');
    await h.command(item, 'withdraw', h.publisher, { reason: '更新' });
    await h.call('GET', path, undefined, undefined, 404);
  });
});

describe('跨模块的编辑、公开和期限', () => {
  it('工作台模板可直接建稿；同一正文隐藏后自动摘要和搜索均同步更新', async () => {
    const templates = await h.call('GET', '/editor/templates', h.editor);
    const item = templates.items.find((t: { key: string }) => t.key === 'event');
    const page = await h.create({ ...item.data, title: '开放日二' }, h.editor);
    await h.command(page, 'publish', h.publisher);
    const category = await h.publish({ kind: 'category', title: '研究' });
    const post = await h.create({
      kind: 'post',
      title: '公开正文',
      categoryId: category.id,
      blocks: [{ type: 'text', body: '旧版摘录Z3' }, text],
    });
    const pub = await h.command(post, 'publish');
    assert.equal((await h.call('GET', '/posts/' + pub.id)).summary, '旧版摘录Z3');
    const draft = (await h.call('GET', '/editor/documents/' + pub.id, h.editor)).data;
    draft.blocks[0].hidden = true;
    const saved = await h.save(pub, draft);
    await h.call('GET', `/editor/documents/${pub.id}/preview`, h.editor);
    assert.equal((await h.call('GET', '/posts/' + pub.id)).summary, '旧版摘录Z3');
    await h.command(saved, 'publish');
    const updated = await h.call('GET', '/posts/' + pub.id);
    assert.equal(updated.summary, '示例内容');
    assert.ok(!JSON.stringify(updated).includes('旧版摘录Z3'));
    assert.equal((await h.call('GET', '/search?q=' + encodeURIComponent('旧版摘录Z3'))).total, 0);
  });
  it('授权队员按赛季、组别、技能筛选；普通编辑不能查看未公开简介；封存、解封与清除有不同效果', async () => {
    const s = await h.publish(season('group-demo'));
    const assignment = { seasonId: s.id, group: 'A', role: '记录员', contribution: '样例' };
    const p = await h.call('POST', '/archive/members', h.archivist, {
      code: 'ER01',
      name: '内部合成称呼',
      assignments: [assignment],
      skills: ['CAD'],
      milestones: [{ date: '2026-08-01', title: '样例' }],
    });
    const base = '/archive/members/' + p.id;
    const data = {
      kind: 'profile',
      slug: 'sample-a',
      title: '样例Z',
      role: '记录员',
      seasons: [assignment],
      skills: ['CAD'],
    };
    const d = await h.call('POST', base + '/profile', h.archivist, data);
    await h.call('GET', `/editor/documents/${d.id}/history/1`, h.editor, undefined, 403);
    assert.equal((await h.call('GET', '/editor/documents?kind=profile', h.editor)).total, 0);
    await h.call('PUT', base + '/consent', h.archivist, {
      action: 'grant',
      revision: 1,
      evidence: 'SAMPLE',
      expiresAt: new Date(+h.ctx.now() + 100000).toISOString(),
    });
    const pub = await h.command(d, 'publish', h.publisher);
    const cards = await h.call('GET', `/members?group=A&seasonId=${s.id}&skill=CAD`);
    assert.equal(cards.total, 1);
    assert.deepEqual(cards.facets.groups, ['A']);
    assert.equal((await h.call('GET', '/search?q=' + encodeURIComponent('内部合成称呼'))).total, 0);
    assert.equal((await h.call('GET', '/archive/members?skill=CAD', h.archivist)).total, 1);
    assert.ok(
      (await h.call('GET', '/editor/attention?type=profile', h.archivist)).items.some(
        (x: { id: string }) => x.id === pub.id,
      ),
    );
    const erase = { confirmCode: p.code, expectedVersion: 1, reason: '测试清理' };
    await h.call('DELETE', base, h.archivist, erase, 409);
    const toggle = (expectedVersion: number, archived: boolean) =>
      h.call('PUT', base + '/archive', h.archivist, { archived, expectedVersion, reason: '测试' });
    await toggle(1, true);
    await h.call('GET', '/members/' + pub.id, undefined, undefined, 404);
    await toggle(2, false);
    await h.call('GET', '/members/' + pub.id, undefined, undefined, 404);
    await toggle(3, true);
    await h.call('DELETE', base, h.archivist, { ...erase, expectedVersion: 4 });
    await h.call('GET', base, h.archivist, undefined, 404);
    await h.call('GET', '/editor/documents/' + pub.id, h.publisher, undefined, 404);
    const p2 = await h.call('POST', '/archive/members', h.archivist, { code: 'NEW02', name: '合成' });
    const d2 = await h.call('POST', `/archive/members/${p2.id}/profile`, h.archivist, data);
    const preview = await h.call('GET', `/editor/documents/${d2.id}/preview`, h.archivist);
    assert.ok(preview.errors.some((e: { field: string }) => e.field === 'slug'));
  });
  it('资料版本升级沿用稳定地址；授权临界点按毫秒生效，不需要写入或清缓存', async () => {
    const item = {
      kind: 'resource',
      title: '参考材料',
      category: 'CAD',
      slug: 'cad-guide',
      license: 'CC0',
      versionLabel: '1',
      tags: ['校内'],
      credit: '示例',
      visibility: 'public',
      source: { type: 'external', url: 'https://example.org/v1' },
    };
    const v1 = await h.publish(item);
    const path = `/resources/${v1.id}/download`;
    const v2 = await h.save(v1, {
      ...item,
      versionLabel: '2',
      source: { type: 'external', url: 'https://example.org/v2' },
      expiresAt: new Date(+h.ctx.now() + 1000).toISOString(),
    });
    assert.equal((await h.http('GET', path)).headers.location, 'https://example.org/v1');
    await h.command(v2, 'publish');
    const list = await h.call('GET', '/resources?category=CAD&license=CC0&type=external&sort=updated');
    assert.equal(list.total, 1);
    assert.equal(list.items[0].versionLabel, '2');
    assert.equal(list.items[0].externalHost, 'example.org');
    assert.deepEqual(list.facets.licenses, ['CC0']);
    assert.equal((await h.http('GET', path)).headers.location, 'https://example.org/v2');
    h.move(999);
    assert.equal((await h.http('GET', path)).statusCode, 302);
    h.move(1);
    await h.call('GET', path, undefined, undefined, 404);
    assert.equal((await h.call('GET', '/resources?category=CAD')).total, 0);
    assert.ok(
      (await h.call('GET', '/editor/attention?type=resource', h.publisher)).items.some(
        (r: { id: string }) => r.id === v1.id,
      ),
    );
  });
  it('待核图片不对档案员开放，人像确认与证明编号不进入编辑视图', async () => {
    const sample = await sharp({ create: { width: 8, height: 6, channels: 3, background: 'blue' } })
      .png()
      .toBuffer();
    const a = await h.upload('draft.png', sample);
    const path = '/editor/assets/' + a.id;
    await h.call('GET', path + '/preview/thumb', h.archivist, undefined, 403);
    await h.call(
      'PUT',
      path + '/permission',
      h.publisher,
      {
        action: 'approve',
        scopes: ['profile'],
        credit: '示例',
        reviewed: true,
        expectedVersion: 1,
        evidence: '标号',
        expiresAt: '2099-01-01T00:00:00Z',
      },
      422,
    );
    await h.approve(a.id, ['profile']);
    assert.equal((await h.http('GET', path + '/preview/thumb', h.archivist)).statusCode, 200);
    assert.equal((await h.call('GET', path, h.publisher)).reviews[0].evidence, 'test-license');
    assert.equal((await h.call('GET', path, h.editor)).reviews, undefined);
    await h.call('GET', path + '/preview/thumb', h.editor, undefined, 403);
    await h.call('GET', `/media/${a.id}/web`, undefined, undefined, 404);
  });
});
