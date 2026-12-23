import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { eraseMember, unlistProfile } from '../archive/privacy.js';
import { bytes, prepareAsset, writeObjects } from '../assets/store.js';
import { validateGitHubBootstrap, type Settings } from '../core/config.js';
import type { Database, Row, Tx } from '../core/db.js';
import { digest, uuid } from '../core/shared.js';
import { revocations } from '../core/revocation.js';
import { draft, references } from '../editor/model.js';
import { bundle } from './bundle.js';
import { addAccount } from '../accounts/session.js';
import { githubIssuer } from '../accounts/providers.js';

const common = ['documents', 'revisions', 'paths', 'assets'] as const;
const full = [
  'users',
  'identities',
  'people',
  ...common,
  'post_owners',
  'retired_paths',
  'profile_grants',
  'asset_reviews',
  'audit',
] as const;
type Table = (typeof full)[number];
const manifest = z.strictObject({
  format: z.literal('team-site-v1'),
  purpose: z.enum(['backup', 'export']),
  createdAt: z.iso.datetime(),
  environment: z.enum(['production', 'development', 'demo', 'test']).nullable(),
  checkpoint: uuid.nullable(),
  currentSeason: uuid.nullable(),
  seasonVersion: z.number().int(),
  tables: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))),
});
export interface Disaster {
  passphrase: string;
  ledger: string;
}
export async function exportTo(db: Database, dir: string, disaster?: Disaster) {
  const files = await bundle(dir, true, disaster?.passphrase);
  const dump = async (tx: Tx) => {
    const tables: Partial<Record<Table, Row[]>> = {};
    const checkpoint = disaster ? randomUUID() : null;
    const createdAt = new Date().toISOString();
    const control = await tx.required<{
      current_season: string | null;
      season_version: number;
      environment: string | null;
      quarantined: boolean;
    }>('SELECT current_season,season_version,environment,quarantined FROM site_control');
    if (control.quarantined) throw new Error('还原隔离期间不能再次导出或备份');
    if (disaster) {
      await mkdir(dirname(disaster.ledger), { recursive: true });
      await appendFile(
        disaster.ledger,
        JSON.stringify({ at: createdAt, kind: 'checkpoint', id: checkpoint }) + '\n',
        { mode: 0o600, flush: true },
      );
      for (const table of full) tables[table] = await tx.query(`SELECT * FROM ${table}`);
    } else {
      // A hand-off package is NOT a database dump. Keep private roster/identities/evidence out, even for alumni.
      // If either pointer is team-only, omit that whole resource (including its aliases).
      tables.documents = await tx.query(`SELECT * FROM documents d WHERE d.kind <> 'profile'
        AND (d.kind <> 'resource' OR NOT EXISTS (SELECT 1 FROM revisions r WHERE r.doc_id=d.id
        AND r.rev IN (d.draft,d.released) AND r.payload->>'visibility' IS DISTINCT FROM 'public'))`);
      for (const d of tables.documents) {
        d.updated_by = null;
        d.feedback = null;
      }
      const kept = new Set(tables.documents.map((row) => row.id));
      tables.revisions = (
        await tx.query(`SELECT r.* FROM revisions r JOIN documents d ON d.id=r.doc_id WHERE d.kind<>'profile'
        AND (d.kind <> 'resource' OR r.payload->>'visibility'='public') AND (r.released_at IS NOT NULL OR d.draft=r.rev)`)
      ).filter((r) => kept.has(r.doc_id));
      for (const rev of tables.revisions) rev.author_id = null;
      tables.paths = (await tx.query('SELECT * FROM paths')).filter((r) => kept.has(r.doc_id));
      const used = new Set(
        tables.revisions.flatMap((rev) => references(draft.parse(rev.payload), true).assets.map((a) => a.id)),
      );
      tables.assets = (
        await tx.query(`SELECT * FROM assets WHERE status='approved' AND expires_at>now() AND NOT (scopes ? 'profile')
        AND (media_type='image' OR scopes ? 'file-public')`)
      ).filter((a) => used.has(String(a.id)));
      for (const a of tables.assets) {
        a.evidence = null;
        a.approved_by = null;
        a.created_by = null;
        a.expires_at = null;
        a.scopes = [];
        a.status = 'pending';
        a.people_status = 'unknown';
      }
    }
    for (const asset of tables.assets ?? []) {
      const id = uuid.parse(asset.id);
      const derived = !disaster && asset.media_type === 'image';
      const data = await bytes(tx, id, derived ? 'web' : 'source');
      if (derived) {
        asset.filename = `${id}.webp`;
        asset.mime = 'image/webp';
        asset.size_bytes = data.length;
        asset.sha256 = digest(data);
      }
      if (digest(data) !== asset.sha256) throw new Error(`素材校验失败 ${id}`);
      await files.put(`${id}.bin`, data);
    }
    const info = {
      format: 'team-site-v1',
      purpose: disaster ? 'backup' : 'export',
      checkpoint,
      createdAt,
      environment: disaster ? control.environment : null,
      currentSeason: control.current_season,
      seasonVersion: control.season_version,
      tables,
    };
    const data = Buffer.from(JSON.stringify(info, null, 2));
    await files.put('manifest.json', data);
    if (!disaster)
      await files.put('checksums.json', Buffer.from(JSON.stringify({ 'manifest.json': digest(data) })));
    return { purpose: info.purpose, documents: tables.documents?.length, assets: tables.assets?.length };
  };
  // Serialize checkpoints with revocations. A public content export is read-only.
  return disaster ? db.write(dump) : db.read(dump);
}

const logLine = z.object({
  kind: z.enum([...revocations, 'checkpoint']),
  id: z.string().min(1),
  at: z.iso.datetime(),
});
async function replay(tx: Tx, ledger: string, checkpoint: string) {
  const lines = (await readFile(ledger, 'utf8'))
    .split('\n')
    .filter(Boolean)
    .map((s) => logLine.parse(JSON.parse(s)));
  const pos = lines.findIndex((row) => row.kind === 'checkpoint' && row.id === checkpoint);
  if (pos < 0) throw new Error('撤销清单缺失备份检查点；拒绝启用旧数据');
  const rows = lines.slice(pos + 1);
  for (const { kind, id } of rows) {
    switch (kind) {
      case 'account':
        await tx.query("UPDATE users SET state='disabled' WHERE id=$1", [id]);
        break;
      case 'identity':
        await tx.query('DELETE FROM identities WHERE id=$1', [id]);
        break;
      case 'asset':
        await tx.query("UPDATE assets SET status='revoked' WHERE id=$1", [id]);
        break;
      case 'erase-asset':
        await tx.query('DELETE FROM assets WHERE id=$1', [id]);
        break;
      case 'erase-member':
        await eraseMember(tx, id);
        break;
      case 'document':
      case 'lock':
        await tx.query('UPDATE documents SET online=false,locked=locked OR $2 WHERE id=$1', [
          id,
          kind === 'lock',
        ]);
        break;
      case 'person':
      case 'profile':
        if (kind === 'person') await tx.query('UPDATE people SET archived=true WHERE id=$1', [id]);
        await unlistProfile(tx, id, new Date());
        break;
      // No sessions, codes or invitations are restored. Restored instances always start frozen.
      case 'freeze':
      case 'invite':
      case 'checkpoint':
        break;
    }
  }
  // Invitations are not restored. Never strand an unapproved identity on an unconfirmable request.
  await tx.query("DELETE FROM identities WHERE user_id IN (SELECT id FROM users WHERE state='pending')");
  await tx.query(
    "UPDATE users SET state='disabled' WHERE NOT EXISTS(SELECT 1 FROM identities i WHERE i.user_id=users.id)",
  );
  await tx.query(
    'UPDATE site_control SET current_season=NULL WHERE NOT EXISTS (SELECT 1 FROM documents d WHERE d.id=current_season AND d.online)',
  );
  return rows.filter((row) => row.kind !== 'checkpoint').length;
}

export async function importFrom(db: Database, dir: string, disaster?: Disaster) {
  const files = await bundle(dir, false, disaster?.passphrase);
  const data = await files.get('manifest.json');
  if (
    !disaster &&
    JSON.parse((await files.get('checksums.json')).toString('utf8'))['manifest.json'] !== digest(data)
  )
    throw new Error('清单校验失败');
  const info = manifest.parse(JSON.parse(data.toString('utf8')));
  if (info.purpose !== (disaster ? 'backup' : 'export') || !!disaster !== !!info.checkpoint)
    throw new Error('不能混用灾备和内容包');
  const { tables } = info;
  // Pre-ownership team-site-v1 backups omit this table. An explicit empty table is authoritative.
  const legacyOwnership = !!disaster && tables.post_owners === undefined;
  return db.write(async (tx) => {
    if (
      await tx.one(
        'SELECT 1 FROM documents UNION ALL SELECT 1 FROM assets UNION ALL SELECT 1 FROM people LIMIT 1',
      )
    )
      throw new Error('导入目标必须是空内容库');
    if (disaster && (await tx.one('SELECT 1 FROM users LIMIT 1')))
      throw new Error('灾备还原须先准备全新的空库');
    if (disaster) {
      const { environment } = await tx.required('SELECT environment FROM site_control');
      if (!info.environment || (environment && environment !== info.environment))
        throw new Error('灾备所属环境不匹配');
      await tx.query('UPDATE site_control SET environment=$1,restore_checkpoint=$2', [
        info.environment,
        info.checkpoint,
      ]);
    }
    for (const table of disaster ? full : common) {
      if (table === 'post_owners' && legacyOwnership) continue;
      const rows = tables[table];
      if (!rows) throw new Error(`缺少 ${table}`);
      for (const row of rows) {
        if (table === 'revisions') row.payload = draft.parse(row.payload);
        if (disaster) continue;
        if (table === 'documents') {
          if (row.kind === 'profile') throw new Error('不能从普通内容包导入成员档案');
          row.updated_by = null;
          row.person_id = null;
          row.online = false;
        }
        if (table === 'revisions') row.author_id = null;
        if (table === 'assets')
          Object.assign(row, {
            evidence: null,
            approved_by: null,
            created_by: null,
            status: 'pending',
            expires_at: null,
            scopes: [],
            people_status: 'unknown',
          });
      }
      if (rows.length)
        await tx.query(
          `INSERT INTO ${table} ${table === 'audit' ? 'OVERRIDING SYSTEM VALUE' : ''}
        SELECT * FROM jsonb_populate_recordset(NULL::${table},$1::jsonb)`,
          [JSON.stringify(rows)],
        );
    }
    if (
      await tx.one(`SELECT 1 FROM documents d LEFT JOIN revisions r ON r.doc_id=d.id AND r.rev=coalesce(d.draft,d.released)
      WHERE r.rev IS NULL OR r.payload->>'kind'<>d.kind`)
    )
      throw new Error('文档和版本记录不匹配');
    if (legacyOwnership) {
      // Match the ownership migration: never infer a creator from a later revision or reviewer.
      await tx.query(`INSERT INTO post_owners(doc_id, owner_id)
        SELECT d.id, r.author_id FROM documents d
        JOIN revisions r ON r.doc_id=d.id AND r.rev=1
        WHERE d.kind='post' AND r.author_id IS NOT NULL`);
    }
    for (const row of tables.assets!) {
      const id = uuid.parse(row.id),
        raw = await files.get(`${id}.bin`);
      if (digest(raw) !== row.sha256 || raw.length !== row.size_bytes) throw new Error(`文件校验失败 ${id}`);
      const asset = await prepareAsset(z.string().parse(row.filename), raw);
      if (asset.mediaType !== row.media_type || asset.mime !== row.mime) throw new Error('文件类型不符');
      await writeObjects(tx, id, asset.objects);
    }
    let denied = 0;
    if (disaster) {
      await tx.query(
        `UPDATE site_control SET current_season=$1,season_version=$2,frozen=true,quarantined=true`,
        [info.currentSeason, info.seasonVersion],
      );
      await tx.query(
        `SELECT setval(pg_get_serial_sequence('audit','seq'),COALESCE(MAX(seq),0)+1,false) FROM audit`,
      );
      denied = await replay(tx, disaster.ledger, info.checkpoint!);
    } else {
      // Reopen previously published versions as distinct drafts; never overwrite original publication times.
      await tx.query(`INSERT INTO revisions(doc_id,rev,payload,saved_at) SELECT d.id,d.version+1,r.payload,now()
        FROM documents d JOIN revisions r ON d.id=r.doc_id AND r.rev=d.released WHERE d.draft IS NULL`);
      await tx.query(
        `UPDATE documents SET draft=coalesce(draft,version+1),version=version+1,review='editing',feedback=NULL`,
      );
    }
    return {
      documents: tables.documents!.length,
      assets: tables.assets!.length,
      denied,
      quarantined: !!disaster,
    };
  });
}
async function recoveryAdmins(tx: Tx, issuers: string[], portalAdmins: string[]) {
  const { n } = await tx.required<{ n: number }>(
    `SELECT COUNT(*)::int n FROM users u WHERE roles ? 'admin' AND state='active' AND (term_end IS NULL OR term_end>now())
    AND EXISTS (SELECT 1 FROM identities i WHERE i.user_id=u.id AND
      ($1::jsonb ? i.issuer OR (i.issuer='urn:ftc:portal' AND $2::jsonb ? i.subject)))
    AND NOT EXISTS (SELECT 1 FROM identities p WHERE p.user_id=u.id AND p.issuer='urn:ftc:portal'
      AND NOT ($2::jsonb ? p.subject))`,
    [JSON.stringify(issuers), JSON.stringify(portalAdmins)],
  );
  return n;
}

/** Offline, explicit quorum repair. No reassignment, reactivation or reuse of an existing identity. */
export async function addRecoveryAdmins(
  db: Database,
  ledger: string,
  issuers: string[],
  owners: { issuer: string; subject: string; label: string }[],
  portalAdmins: string[] = [],
  identityPolicy: Settings['deploymentIdentityPolicy'] = 'multi-provider',
) {
  return db.write(async (tx) => {
    const control = await tx.one<{ restore_checkpoint: string }>(
      'SELECT restore_checkpoint FROM site_control WHERE quarantined',
    );
    if (!control?.restore_checkpoint) throw new Error('只能在还原隔离期间补充管理员');
    await replay(tx, ledger, control.restore_checkpoint);
    if ((await recoveryAdmins(tx, issuers, portalAdmins)) >= 2)
      throw new Error('已有两名有效管理员，请使用正常邀请流程');
    if (identityPolicy === 'github-only') {
      if (!issuers.includes(githubIssuer)) throw new Error('github-only 需要已配置的 GitHub 登录来源');
      validateGitHubBootstrap(
        owners.map(({ issuer, subject, label }) => ({
          provider: issuer === githubIssuer ? 'github' : '',
          subject,
          label,
        })),
      );
    } else if (
      owners.length !== 2 ||
      new Set(owners.map((p) => p.issuer)).size !== 2 ||
      owners.some((p) => !issuers.includes(p.issuer))
    )
      throw new Error('请在 BOOTSTRAP_ADMINS 中临时指定恰好两位分别使用不同登录来源的新负责人');
    for (const owner of owners) {
      if (
        await tx.one('SELECT 1 FROM identities WHERE issuer=$1 AND subject=$2', [owner.issuer, owner.subject])
      )
        throw new Error('不能复用已有身份或重新启用停用的账号');
      const id = await addAccount(tx, owner.label, ['admin'], null, owner.issuer, owner.subject, true);
      await tx.query(
        "INSERT INTO audit(occurred_at,action,target,detail) VALUES(now(),'ops.new_recovery_admin',$1,'{}')",
        [id],
      );
    }
    return { created: owners.length, quarantined: true };
  });
}
export async function acceptRecovery(
  db: Database,
  ledger: string,
  issuers: string[],
  portalAdmins: string[] = [],
) {
  return db.write(async (tx) => {
    const control = await tx.one<{ restore_checkpoint: string }>(
      'SELECT restore_checkpoint FROM site_control WHERE quarantined',
    );
    if (!control?.restore_checkpoint) throw new Error('当前站点不在还原隔离状态');
    await replay(tx, ledger, control.restore_checkpoint);
    if ((await recoveryAdmins(tx, issuers, portalAdmins)) < 2) throw new Error('须核实至少两位在任管理员');
    await tx.query('UPDATE site_control SET quarantined=false,frozen=true,restore_checkpoint=NULL');
    await tx.query(
      "INSERT INTO audit(occurred_at,action,target,detail) VALUES(now(),'ops.restored','site','{}')",
    );
    return { quarantined: false, frozen: true };
  });
}
