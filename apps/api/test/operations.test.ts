import { strict as assert } from 'node:assert';
import { randomBytes } from 'node:crypto';
import { mkdtempDisposable, readFile, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import sharp from 'sharp';
import { catalog, isReferencedImage } from '../src/catalog/snapshot.js';
import { Database } from '../src/core/db.js';
import { initializeAccounts } from '../src/accounts/session.js';
import { bundle } from '../src/operations/bundle.js';
import {
  importFrom,
  exportTo,
  acceptRecovery,
  addRecoveryAdmins,
  type Disaster,
} from '../src/operations/transfer.js';
import { config, season, start, testDatabase, text, type Harness } from './helper.js';

describe('可携内容与隔离灾备', () => {
  let temp: Awaited<ReturnType<typeof mkdtempDisposable>>, h: Harness, disaster: Disaster;
  let backup: string,
    portable: string,
    assetId: string,
    pictureId: string,
    resourceId: string,
    erasedId: string,
    erasedProfile: string,
    erasedAsset: string,
    profileId: string,
    personId: string,
    memberId: string,
    articleOwner: string,
    originalPostId: string,
    prunedPostId: string;
  let page: { id: string; version: number },
    retained: { id: string; version: number },
    later: { id: string; version: number };
  before(async () => {
    temp = await mkdtempDisposable(join(tmpdir(), 'ftc8347-backup-'));
    backup = join(temp.path, 'disaster');
    portable = join(temp.path, 'portable');
    disaster = { passphrase: randomBytes(32).toString('hex'), ledger: join(temp.path, 'ledger.ndjson') };
    h = await start({ pg: 'SRC', config: { ...config(), ledger: disaster.ledger } });
    const s = await h.publish(season('season-sample'));
    await h.call('PUT', '/editor/current-season', h.publisher, { expectedVersion: 0, seasonId: s.id });
    const v1 = { kind: 'page', title: '活动页', slug: 'original', blocks: [text] };
    const v2 = await h.save(await h.publish(v1), { ...v1, slug: 'edited' });
    page = await h.command(v2, 'publish');
    const picture = await h.upload(
      'preview.png',
      await sharp({ create: { width: 40, height: 28, channels: 3, background: 'blue' } })
        .png()
        .toBuffer(),
    );
    pictureId = picture.id;
    await h.approve(picture.id, ['page'], '合成图', '2099-01-01T00:00:00Z');
    retained = await h.publish({ ...v1, title: '继续展示', slug: 'retained', coverId: pictureId });
    later = await h.publish({ ...v1, title: '核对期间下线', slug: 'later' });
    const file = await h.upload('text.md', Buffer.from('# Portable example'));
    assetId = file.id;
    await h.approve(file.id, ['file-public'], 'N/A', '2099-01-01T00:00:00Z');
    const item = {
      kind: 'resource',
      title: '可携指南',
      category: '手册',
      seasonId: s.id,
      license: 'CC BY',
      credit: '合成',
      versionLabel: 'v1',
      visibility: 'public',
      source: { type: 'file', assetId: file.id },
    };
    resourceId = (await h.publish(item)).id;
    await h.publish({
      ...item,
      title: '队内保留',
      visibility: 'team',
      source: { type: 'external', url: 'https://example.org/private-team' },
    });
    const p = await h.call('POST', '/archive/members', h.archivist, {
      name: '私有姓名',
      code: 'PRIVATETEST',
      notes: '私密记录',
    });
    personId = p.id;
    const profile = await h.call('POST', `/archive/members/${p.id}/profile`, h.archivist, {
      kind: 'profile',
      title: '公开代号',
      role: '组长',
    });
    profileId = profile.id;
    await h.call('PUT', `/archive/members/${p.id}/consent`, h.archivist, {
      action: 'grant',
      revision: profile.draft,
      evidence: 'form-only-for-archive',
      expiresAt: '2099-01-01T00:00:00Z',
    });
    await h.command(profile, 'publish');
    erasedId = (
      await h.call('POST', '/archive/members', h.archivist, { code: 'EXPIRED', name: '待清除的合成档案' })
    ).id;
    erasedProfile = (
      await h.call('POST', `/archive/members/${erasedId}/profile`, h.archivist, {
        kind: 'profile',
        title: '待清稿件',
      })
    ).id;
    erasedAsset = (await h.upload('old.md', Buffer.from('remove this fixture'))).id;
    memberId = (await h.call('GET', '/auth/me', h.member)).id;
    await h.call('POST', '/admin/invitations', h.owner, {
      type: 'join',
      label: '临时',
      roles: ['member'],
      termEnd: null,
    });
    const post = { kind: 'post', title: '投稿测试', blocks: [text] };
    articleOwner = (await h.call('GET', '/auth/me', h.editor)).id;
    const original = await h.create(post, h.editor);
    originalPostId = original.id;
    await h.save(original, { ...post, title: '审阅者修改' }, h.publisher);
    let pruned = await h.create(post, h.editor);
    prunedPostId = pruned.id;
    for (let i = 0; i < 20; i++)
      pruned = await h.save(pruned, { ...post, title: `审阅修改 ${i}` }, h.publisher);
    await h.call('GET', `/editor/documents/${prunedPostId}/history/1`, h.publisher, undefined, 404);
    await exportTo(h.ctx.db, portable);
    await exportTo(h.ctx.db, backup, disaster);
  });
  after(async () => {
    await h?.close();
    await temp?.remove();
  });
  it('内容迁移排除身份、私有档案、简介、队内资料和凭证；保留旧址，文件校验错误时整批回滚', async () => {
    const manifest = await readFile(join(portable, 'manifest.json'), 'utf8');
    for (const secret of [
      '私有姓名',
      '私密记录',
      '公开代号',
      'form-only-for-archive',
      'PRIVATETEST',
      'test-license',
      memberId,
      articleOwner,
      'post_owners',
      'private-team',
      '队内保留',
    ])
      assert.ok(!manifest.includes(secret), secret);
    assert.match(manifest, /\/p\/original/);
    assert.match(manifest, /\/p\/edited/);
    const file = join(portable, `${assetId}.bin`),
      old = await readFile(file);
    const target = await Database.open(testDatabase('PORTABLE'));
    try {
      await writeFile(file, 'damaged');
      await assert.rejects(importFrom(target, portable), /文件校验失败/);
      assert.equal(await target.read((tx) => tx.one('SELECT 1 FROM documents LIMIT 1')), undefined);
      await writeFile(file, old);
      const imported = await importFrom(target, portable);
      assert.equal(imported.assets, 2);
      await target.read(async (tx) => {
        assert.equal((await catalog(tx, h.ctx)).entries.size, 0);
        assert.equal(await tx.one('SELECT 1 FROM documents WHERE draft IS NULL OR online'), undefined);
        assert.equal(
          await tx.one("SELECT 1 FROM assets WHERE status<>'pending' OR evidence IS NOT NULL"),
          undefined,
        );
        assert.equal((await tx.query('SELECT path FROM paths WHERE doc_id=$1', [page.id])).length, 2);
        assert.equal((await tx.query('SELECT * FROM users')).length, 0);
        assert.equal(await tx.one('SELECT 1 FROM post_owners LIMIT 1'), undefined);
        assert.ok(await tx.one('SELECT 1 FROM documents WHERE id=$1', [prunedPostId]));
        assert.equal(
          (await tx.required('SELECT mime FROM assets WHERE id=$1', [pictureId])).mime,
          'image/webp',
        );
      });
      await assert.rejects(importFrom(target, portable), /空内容库/);
    } finally {
      await target.close();
    }
  });
  it('灾备拒绝口令错误、不同环境、缺失检查点，失败不写入业务数据', async () => {
    const files = await readdir(backup);
    assert.ok(files.includes('manifest.json.enc') && !files.includes('manifest.json'));
    const db = await Database.open(testDatabase('OPS'));
    try {
      await assert.rejects(importFrom(db, backup, { ...disaster, passphrase: 'x'.repeat(40) }));
      const blank = join(temp.path, 'blank.ndjson');
      await writeFile(blank, '');
      await assert.rejects(importFrom(db, backup, { ...disaster, ledger: blank }), /检查点/);
      await db.bindEnvironment('development');
      await assert.rejects(importFrom(db, backup, disaster), /所属环境/);
      assert.equal(await db.read((tx) => tx.one('SELECT * FROM users LIMIT 1')), undefined);
    } finally {
      await db.close();
    }
  });
  it('灾备保留原始文章归属；仅在旧清单缺少归属表时从初始修订回填', async () => {
    const source = await bundle(backup, false, disaster.passphrase);
    const manifestData = await source.get('manifest.json');
    const info = JSON.parse(manifestData.toString('utf8')) as {
      tables: { assets: { id: string }[]; post_owners?: { doc_id: string; owner_id: string }[] };
    };
    assert.equal(info.tables.post_owners?.length, 2);

    async function assertOwners(dir: string, expected: string[]) {
      const db = await Database.open('memory://');
      try {
        await importFrom(db, dir, disaster);
        const owners = await db.read((tx) =>
          tx.query<{ doc_id: string; owner_id: string }>(
            'SELECT doc_id,owner_id FROM post_owners ORDER BY doc_id',
          ),
        );
        assert.deepEqual(
          owners,
          expected.sort().map((id) => ({ doc_id: id, owner_id: articleOwner })),
        );
      } finally {
        await db.close();
      }
    }

    await assertOwners(backup, [originalPostId, prunedPostId]);
    for (const [name, expected] of [
      ['absent', [originalPostId]],
      ['empty', []],
    ] as const) {
      const dir = join(temp.path, `ownership-${name}`);
      const variant = await bundle(dir, true, disaster.passphrase);
      if (name === 'absent') delete info.tables.post_owners;
      else info.tables.post_owners = [];
      await variant.put('manifest.json', Buffer.from(JSON.stringify(info)));
      for (const a of info.tables.assets) {
        const key = `${a.id}.bin`;
        await variant.put(key, await source.get(key));
      }
      await assertOwners(dir, [...expected]);
    }
  });
  it('重放撤稿、撤图、资料授权、个人授权和停权；核对期间继续下线，接管后保持冻结', async () => {
    await h.command(page, 'lock', h.backup, { reason: '已撤' });
    await h.call('PUT', `/archive/members/${erasedId}/archive`, h.archivist, {
      expectedVersion: 1,
      archived: true,
      reason: '合成测试',
    });
    await h.call('DELETE', `/archive/members/${erasedId}`, h.archivist, {
      expectedVersion: 2,
      confirmCode: 'EXPIRED',
      reason: '清理',
    });
    await h.call('DELETE', `/editor/assets/${erasedAsset}`, h.publisher);
    for (const id of [assetId, pictureId])
      await h.call('PUT', `/editor/assets/${id}/permission`, h.owner, {
        action: 'revoke',
        expectedVersion: 2,
        reason: '许可结束',
      });
    await h.call('PUT', `/archive/members/${personId}/consent`, h.archivist, {
      action: 'revoke',
      reason: '本人要求',
    });
    await h.call('PATCH', `/admin/accounts/${memberId}`, h.owner, {
      state: 'disabled',
      roles: ['member'],
      expectedVersion: 1,
      termEnd: null,
      reason: '离任',
    });
    const db = await Database.open(testDatabase('RESTORE'));
    try {
      const restored = await importFrom(db, backup, disaster);
      assert.equal(restored.quarantined, true);
      assert.ok(restored.denied >= 5);
      await assert.rejects(initializeAccounts({ ...h.ctx, db }), /尚未核验/);
      assert.equal((await db.read((tx) => catalog(tx, h.ctx))).entries.size, 0);
      await h.command(later, 'withdraw', h.publisher, { reason: '隔离期间撤回' });
      await assert.rejects(acceptRecovery(db, disaster.ledger, ['not-the-issuer']), /两位/);
      await acceptRecovery(db, disaster.ledger, ['demo']);
      await db.read(async (tx) => {
        const c = await catalog(tx, h.ctx);
        assert.equal(c.control.frozen, true);
        assert.ok(c.currentSeason);
        assert.ok(c.entries.has(retained.id));
        for (const id of [profileId, resourceId, page.id, later.id]) assert.equal(c.entries.has(id), false);
        assert.equal(isReferencedImage(c, pictureId), false);
        assert.equal(await tx.one('SELECT 1 FROM people WHERE id=$1', [erasedId]), undefined);
        assert.equal(await tx.one('SELECT 1 FROM revisions WHERE doc_id=$1', [erasedProfile]), undefined);
        assert.equal(await tx.one('SELECT 1 FROM asset_objects WHERE asset_id=$1', [erasedAsset]), undefined);
        assert.equal(
          (await tx.required('SELECT state FROM users WHERE id=$1', [memberId])).state,
          'disabled',
        );
        assert.equal((await tx.required('SELECT locked FROM documents WHERE id=$1', [page.id])).locked, true);
        assert.equal(
          await tx.one('SELECT 1 FROM sessions UNION ALL SELECT 1 FROM invitations LIMIT 1'),
          undefined,
        );
        assert.equal(
          (await tx.required('SELECT record FROM people WHERE id=$1', [personId])).record !== null,
          true,
        );
      });
      await assert.rejects(acceptRecovery(db, disaster.ledger, ['demo']), /不在还原/);
    } finally {
      await db.close();
    }
  });
  it('门户恢复需要两位仍有管理权限的关联账号', async () => {
    const db = await Database.open('memory://');
    try {
      await importFrom(db, backup, disaster);
      await db.write((tx) =>
        tx.query(
          "UPDATE identities SET issuer='urn:ftc:portal' WHERE issuer='demo' AND subject IN ('owner','backup')",
        ),
      );
      await assert.rejects(acceptRecovery(db, disaster.ledger, [], ['owner', 'unlinked']), /两位/);
      await acceptRecovery(db, disaster.ledger, [], ['owner', 'backup']);
    } finally {
      await db.close();
    }
  });
  it('离线接管只能在隔离、主备不足、两位新身份均已独立核实后执行', async () => {
    const db = await Database.open('memory://');
    const owners = [
      { issuer: 'new1', subject: '1', label: '合成主备一' },
      { issuer: 'new2', subject: '2', label: '合成主备二' },
    ];
    const issuers = owners.map((o) => o.issuer);
    try {
      await assert.rejects(addRecoveryAdmins(db, disaster.ledger, issuers, owners), /隔离/);
      await importFrom(db, backup, disaster);
      await assert.rejects(addRecoveryAdmins(db, disaster.ledger, ['demo'], owners), /正常邀请/);
      await assert.rejects(addRecoveryAdmins(db, disaster.ledger, issuers, owners.slice(0, 1)), /恰好两位/);
      await addRecoveryAdmins(db, disaster.ledger, issuers, owners);
      await acceptRecovery(db, disaster.ledger, issuers);
      assert.deepEqual(
        (await db.read((tx) => tx.required("SELECT roles FROM users WHERE label='合成主备一'"))).roles,
        ['admin'],
      );
    } finally {
      await db.close();
    }
  });
});
