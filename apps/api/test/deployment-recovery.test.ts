import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempDisposable, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { githubIssuer } from '../src/accounts/providers.js';
import { addAccount } from '../src/accounts/session.js';
import { Database } from '../src/core/db.js';
import { addRecoveryAdmins } from '../src/operations/transfer.js';

const owners = ['12345', '23456', '34567'].map((subject) => ({
  issuer: githubIssuer,
  subject,
  label: `Recovery admin ${subject}`,
}));
const schoolIssuer = 'https://example.org/school';
const exec = promisify(execFile);

// Start at the post-restore checkpoint; these tests exercise recovery, not backup encoding.
async function quarantine(db: Database, ledger: string) {
  const checkpoint = randomUUID();
  await writeFile(
    ledger,
    JSON.stringify({ kind: 'checkpoint', id: checkpoint, at: new Date().toISOString() }) + '\n',
  );
  await db.write(async (tx) => {
    await tx.query('UPDATE site_control SET quarantined=true,frozen=true,restore_checkpoint=$1', [
      checkpoint,
    ]);
  });
}

test('reviewed GitHub-only CLI recovery can add three new admins and release quarantine without unfreezing', async () => {
  await using temp = await mkdtempDisposable(join(tmpdir(), 'deployment-recovery-'));
  const database = join(temp.path, 'database');
  const ledger = join(temp.path, 'revocations.ndjson');
  const db = await Database.open(database);
  try {
    await quarantine(db, ledger);
    await db.write(async (tx) => {
      await addAccount(tx, 'Old admin one', ['admin'], null, schoolIssuer, 'one', true);
      await addAccount(tx, 'Old admin two', ['admin'], null, schoolIssuer, 'two', true);
    });
  } finally {
    await db.close();
  }

  const cli = fileURLToPath(new URL('../src/operations/cli.ts', import.meta.url));
  const run = (...args: string[]) =>
    exec(process.execPath, ['--import', import.meta.resolve('tsx'), cli, ...args], {
      cwd: temp.path,
      env: {
        ...process.env,
        NODE_ENV: 'development',
        API_ORIGIN: 'http://127.0.0.1:8347',
        WEB_ORIGIN: '',
        PORTAL_DATABASE: '',
        PORT: '8347',
        DEPLOYMENT_IDENTITY_POLICY: 'github-only',
        GITHUB_CLIENT_ID: 'fixture-id',
        GITHUB_CLIENT_SECRET: 'fixture-secret',
        OIDC_PROVIDERS: '[]',
        BOOTSTRAP_ADMINS: JSON.stringify(
          owners.map(({ subject, label }) => ({ provider: 'github', subject, label })),
        ),
        DATABASE_URL: database,
        REVOCATION_LOG: ledger,
      },
    });

  await assert.rejects(run('add-recovery-admins'), /用法/);
  await assert.rejects(run('accept-recovery', '--reviewed'), /须核实至少两位/);
  const added = await run('add-recovery-admins', '--reviewed');
  assert.deepEqual(JSON.parse(added.stdout), { created: 3, quarantined: true });
  const status = JSON.parse((await run('status')).stdout);
  assert.equal(status.quarantined, true);
  assert.equal(status.frozen, true);
  await assert.rejects(run('add-recovery-admins', '--reviewed'), /已有两名有效管理员/);
  await assert.rejects(run('accept-recovery'), /用法/);
  const accepted = await run('accept-recovery', '--reviewed');
  assert.deepEqual(JSON.parse(accepted.stdout), { quarantined: false, frozen: true });

  const recovered = await Database.open(database);
  try {
    const actual = await recovered.read((tx) =>
      tx.query(
        `SELECT i.subject,u.state,u.roles FROM identities i JOIN users u ON u.id=i.user_id
      WHERE i.issuer=$1 ORDER BY i.subject`,
        [githubIssuer],
      ),
    );
    assert.deepEqual(
      actual,
      owners.map(({ subject }) => ({ subject, state: 'active', roles: ['admin'] })),
    );
    const audit = await recovered.read((tx) =>
      tx.required(`SELECT count(*)::int n FROM audit WHERE action='ops.new_recovery_admin'`),
    );
    assert.equal(audit.n, owners.length);
  } finally {
    await recovered.close();
  }
});

test('GitHub-only roster validation rejects invalid or reused subjects without partially adding accounts', async () => {
  await using temp = await mkdtempDisposable(join(tmpdir(), 'deployment-recovery-'));
  const ledger = join(temp.path, 'revocations.ndjson');
  const db = await Database.open('memory://');
  const [first, second] = [owners[0]!, owners[1]!];
  const add = (roster: typeof owners) =>
    addRecoveryAdmins(db, ledger, [githubIssuer], roster, [], 'github-only');
  try {
    await assert.rejects(add(owners), /隔离/);
    await quarantine(db, ledger);
    await assert.rejects(add([first]), /BOOTSTRAP_ADMINS/);
    await assert.rejects(add([first, { ...first, label: second.label }]), /BOOTSTRAP_ADMINS/);
    await assert.rejects(add([first, { ...second, subject: `0${second.subject}` }]), /BOOTSTRAP_ADMINS/);
    await assert.rejects(add([first, { ...second, issuer: schoolIssuer }]), /BOOTSTRAP_ADMINS/);
    await assert.rejects(addRecoveryAdmins(db, ledger, [githubIssuer], [first, second]), /恰好两位/);
    await db.write(async (tx) => {
      await addAccount(tx, 'Original account', ['member'], null, githubIssuer, second.subject, true);
    });
    await assert.rejects(add([first, second]), /不能复用已有身份/);
    const users = await db.read((tx) => tx.query('SELECT label FROM users'));
    assert.deepEqual(users, [{ label: 'Original account' }]);
  } finally {
    await db.close();
  }
});
