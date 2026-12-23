import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { providers } from '../accounts/providers.js';
import { settings } from '../core/config.js';
import { Database } from '../core/db.js';
import { acceptRecovery, addRecoveryAdmins, exportTo, importFrom, type Disaster } from './transfer.js';

const help = `用法（从项目根目录执行，先确认目标数据库和目录）
  pnpm ops migrate                    初始化数据库结构、校验已执行迁移
  pnpm ops status                     只显示运行模式、计数和隔离状态
  pnpm ops export <新目录>            迁出可编辑的普通内容包，非公开下载包
  pnpm ops import <目录>              导入空内容库，待复核后手动发布
  pnpm ops backup <新目录>            加密灾备，需 BACKUP_PASSPHRASE
  pnpm ops restore <目录>             隔离恢复至全新空库，重放独立撤销清单
  pnpm ops add-recovery-admins --reviewed  仅隔离期且不足两名管理员时，按部署登录策略补入全新管理员
  pnpm ops accept-recovery --reviewed  完成人工核对后解除隔离，仍暂停新发布
目录可以是绝对路径或相对于仓库根的路径。导出目录不能已存在。`;

function portalAdmins(path?: string) {
  if (!path) return [];
  const portal = new DatabaseSync(path, { readOnly: true });
  try {
    return portal
      .prepare("SELECT name FROM users WHERE role='admin'")
      .all()
      .map((row) => String(row.name));
  } finally {
    portal.close();
  }
}

async function main() {
  const [command, arg, ...extra] = process.argv.slice(2);
  if (!command || command === '--help' || command === 'help') {
    console.log(help);
    return;
  }
  if (
    extra.length ||
    !(['export', 'import', 'backup', 'restore'].includes(command)
      ? arg && !arg.startsWith('-')
      : ['accept-recovery', 'add-recovery-admins'].includes(command)
        ? arg === '--reviewed'
        : ['migrate', 'status'].includes(command) && !arg)
  )
    throw new Error(help);
  const config = await settings();
  if (!config.ledger || config.database === 'memory://')
    throw new Error('本操作要求持久化的数据库和撤销清单路径');
  const dir = resolve(fileURLToPath(new URL('../../../../', import.meta.url)), arg || '.');
  const disaster: Disaster = { ledger: config.ledger, passphrase: process.env.BACKUP_PASSPHRASE || '' };
  if ((command === 'backup' || command === 'restore') && disaster.passphrase.length < 32)
    throw new Error('灾备需要至少 32 字符的 BACKUP_PASSPHRASE');
  const db = await Database.open(config.database);
  try {
    await db.bindEnvironment(config.mode);
    switch (command) {
      case 'status':
      case 'migrate':
        return await db.read((tx) =>
          tx.required(`SELECT environment,quarantined,frozen,
          (SELECT count(*)::int FROM migrations) AS migrations,(SELECT count(*)::int FROM documents) AS documents,
          (SELECT count(*)::int FROM people) AS members,(SELECT count(*)::int FROM assets) AS assets,
          (SELECT count(*)::int FROM audit WHERE action='ops.ledger_failed') AS ledger_write_failures,
          (SELECT count(*)::int FROM users WHERE state='active' AND roles ? 'admin' AND (term_end IS NULL OR term_end>now())) AS active_admins
          FROM site_control`),
        );
      case 'export':
      case 'backup':
        return await exportTo(db, dir, command === 'backup' ? disaster : undefined);
      case 'import':
      case 'restore':
        return await importFrom(db, dir, command === 'restore' ? disaster : undefined);
      case 'add-recovery-admins': {
        const configured = providers(config);
        const owners = config.owners.map((o) => ({ ...o, issuer: configured.get(o.provider)?.issuer ?? '' }));
        return await addRecoveryAdmins(
          db,
          config.ledger,
          [...configured.values()].map((p) => p.issuer),
          owners,
          portalAdmins(config.portalDatabase),
          config.deploymentIdentityPolicy,
        );
      }
      case 'accept-recovery':
        return await acceptRecovery(
          db,
          config.ledger,
          [...providers(config).values()].map((provider) => provider.issuer),
          portalAdmins(config.portalDatabase),
        );
    }
  } finally {
    await db.close();
  }
}
try {
  const result = await main();
  if (result) console.info(JSON.stringify(result, null, 2));
} catch (error) {
  const description =
    error instanceof Error && /[\u3400-\u9fff]/u.test(error.message) && !('code' in error)
      ? error.message
      : '请检查数据库、目录、备份口令、清单完整性与配置。详情请在隔离环境排查，不要上传私密文件。';
  console.error('操作未完成：' + description);
  process.exitCode = 1;
}
