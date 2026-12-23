import { strict as assert } from 'node:assert';
import { mock, test } from 'node:test';
import { githubIssuer, githubProvider, providers } from '../src/accounts/providers.js';
import { addAccount, addIdentity, createSession, initializeAccounts } from '../src/accounts/session.js';
import { buildApp } from '../src/app.js';
import { settings } from '../src/core/config.js';
import { config, cookieOf } from './helper.js';

const github = { clientId: 'fixture-id', clientSecret: 'fixture-secret' };
const school = {
  id: 'school',
  label: 'School',
  issuer: 'https://school.example.org',
  clientId: 'school-client',
  clientSecret: 'school-secret',
};
const owners = [
  { provider: 'github', subject: '12345678', label: 'First admin' },
  { provider: 'github', subject: '23456789', label: 'Second admin' },
];

async function productionSettings(env: NodeJS.ProcessEnv = {}) {
  const previous = process.env;
  const load = mock.method(process, 'loadEnvFile', () => {});
  process.env = {
    NODE_ENV: 'production',
    API_ORIGIN: 'https://site.example.org',
    DATABASE_URL: 'postgresql://site.example.org/site',
    REVOCATION_LOG: 'fixture-revocations.ndjson',
    GITHUB_CLIENT_ID: github.clientId,
    GITHUB_CLIENT_SECRET: github.clientSecret,
    ...env,
  };
  try {
    return await settings();
  } finally {
    process.env = previous;
    load.mock.restore();
  }
}

test('standalone production defaults to GitHub and independent OIDC', async () => {
  await assert.rejects(productionSettings(), /OIDC/);
  for (const policy of [undefined, 'multi-provider']) {
    const conf = await productionSettings({
      DEPLOYMENT_IDENTITY_POLICY: policy,
      OIDC_PROVIDERS: JSON.stringify([school]),
    });
    assert.equal(conf.deploymentIdentityPolicy, 'multi-provider');
    assert.deepEqual([...providers(conf).keys()], ['school', 'github']);
  }
});

test('github-only production validates its provider configuration and retains production requirements', async () => {
  const env = { DEPLOYMENT_IDENTITY_POLICY: 'github-only', BOOTSTRAP_ADMINS: JSON.stringify(owners) };
  const conf = await productionSettings(env);
  assert.equal(conf.deploymentIdentityPolicy, 'github-only');
  assert.deepEqual(conf.owners, owners);
  assert.deepEqual([...providers(conf).keys()], ['github']);

  for (const [override, expected] of [
    [{ DEPLOYMENT_IDENTITY_POLICY: 'github' }, /DEPLOYMENT_IDENTITY_POLICY/],
    [{ GITHUB_CLIENT_ID: '' }, /GITHUB_CLIENT_ID/],
    [{ GITHUB_CLIENT_SECRET: ' ' }, /GITHUB_CLIENT_SECRET/],
    [{ OIDC_PROVIDERS: JSON.stringify([school]) }, /OIDC_PROVIDERS/],
    [{ PORTAL_DATABASE: 'fixture-portal.db' }, /PORTAL_DATABASE/],
    [{ DATABASE_URL: 'memory://' }, /PostgreSQL/],
    [{ REVOCATION_LOG: '' }, /撤销记录/],
  ] as const)
    await assert.rejects(productionSettings({ ...env, ...override }), expected);

  for (const invalid of [
    [owners[0]],
    [...owners, { ...owners[0], label: 'Duplicate' }],
    [owners[0], { ...owners[1], provider: 'school' }],
    ...['second-admin', '023456789', '23456789 ', '23e6', '0', '-1', '9007199254740992', 23456789].map(
      (subject) => [owners[0], { ...owners[1], subject }],
    ),
  ])
    await assert.rejects(
      productionSettings({ ...env, BOOTSTRAP_ADMINS: JSON.stringify(invalid) }),
      /BOOTSTRAP_ADMINS/,
    );
});

test('fresh bootstrap requires a quorum under the selected policy', async () => {
  const fresh = { ...config(), mode: 'development' as const, github };
  await assert.rejects(buildApp({ ...fresh, owners }), /独立登录来源/);
  await assert.rejects(buildApp({ ...fresh, deploymentIdentityPolicy: 'github-only' }), /BOOTSTRAP_ADMINS/);
});

test('GitHub OAuth signs in distinct initial admins; existing non-GitHub sessions cannot be used', async (t) => {
  const conf = {
    ...config(),
    mode: 'development' as const,
    deploymentIdentityPolicy: 'github-only' as const,
    github,
    owners,
  };
  const provider = githubProvider(github, async (url, init) => {
    if (url === 'https://github.com/login/oauth/access_token') {
      assert.ok(init?.body instanceof URLSearchParams);
      assert.ok(init.body.get('code_verifier'));
      return Response.json({ access_token: init.body.get('code') });
    }
    assert.equal(url, 'https://api.github.com/user');
    const id = new Headers(init?.headers).get('authorization')!.slice('Bearer '.length);
    return Response.json({ id: Number(id), login: 'display-name-is-not-used-as-the-subject' });
  });
  const { app, ctx } = await buildApp(conf, { providers: new Map([[provider.id, provider]]) });
  t.after(() => app.close());
  const post = (path: string, payload: object = {}) =>
    app.inject({ method: 'POST', url: `/api/v1${path}`, headers: { 'x-site-request': '1' }, payload });
  const who = (cookie: string) => app.inject({ url: '/api/v1/auth/me', headers: { cookie } });

  assert.deepEqual((await app.inject('/api/v1/auth/providers')).json(), {
    providers: [{ id: 'github', label: 'GitHub' }],
    demo: false,
  });
  assert.equal((await post('/auth/school/start')).statusCode, 404);
  assert.equal((await app.inject('/api/v1/auth/school/callback?state=unused&code=unused')).statusCode, 404);
  assert.equal((await post('/auth/demo', { as: 'owner' })).statusCode, 404);

  const users: string[] = [];
  for (const owner of owners) {
    const start = await post('/auth/github/start');
    assert.equal(start.statusCode, 200);
    const authorization = new URL(start.json().url);
    assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256');
    const state = authorization.searchParams.get('state');
    const request = {
      url: `/api/v1/auth/github/callback?state=${state}&code=${owner.subject}`,
      headers: { cookie: cookieOf(start.headers['set-cookie'], 'team_auth_flow') },
    };
    const response = await app.inject(request);
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().status, 'signed_in');
    assert.equal((await app.inject(request)).statusCode, 400);

    const me = await who(cookieOf(response.headers['set-cookie'], 'team_session'));
    assert.equal(me.statusCode, 200);
    assert.equal(me.json().label, owner.label);
    assert.ok(me.json().roles.includes('admin'));
    assert.deepEqual(
      me.json().identities.map((identity: { issuer: string }) => identity.issuer),
      [githubIssuer],
    );
    users.push(me.json().id);
  }
  assert.notEqual(users[0], users[1]);

  await initializeAccounts({ ...ctx, config: { ...conf, owners: [] } });
  const oldSession = await ctx.db.write(async (tx) => {
    await addIdentity(tx, users[0]!, school.issuer, 'legacy-school-admin');
    const identity = await tx.required<{ id: string }>('SELECT id FROM identities WHERE issuer=$1', [
      school.issuer,
    ]);
    return createSession(tx, ctx, users[0]!, identity.id);
  });
  assert.equal((await who(`team_session=${oldSession}`)).statusCode, 401);
});

test('GitHub-only handoff counts only admins with a usable GitHub identity', async (t) => {
  const conf = {
    ...config(),
    mode: 'development' as const,
    deploymentIdentityPolicy: 'github-only' as const,
    github,
    owners,
  };
  const { app, ctx } = await buildApp(conf);
  t.after(() => app.close());
  const [first, backup] = await ctx.db.read((tx) =>
    tx.query<{ id: string; user_id: string }>(
      'SELECT id,user_id FROM identities WHERE issuer=$1 ORDER BY subject',
      [githubIssuer],
    ),
  );
  const { session, pending, legacyAdmin } = await ctx.db.write(async (tx) => ({
    session: await createSession(tx, ctx, first!.user_id, first!.id),
    pending: await addAccount(tx, 'Pending legacy member', ['member'], null, school.issuer, 'pending'),
    legacyAdmin: await addAccount(
      tx,
      'Retained legacy admin',
      ['admin'],
      null,
      school.issuer,
      'legacy',
      true,
    ),
  }));
  const headers = { cookie: `team_session=${session}`, 'x-site-request': '1' };
  const invite = await app.inject({
    method: 'POST',
    url: '/api/v1/admin/invitations',
    headers,
    payload: { type: 'recovery', userId: backup!.user_id },
  });
  assert.equal(invite.statusCode, 200);
  const { id: invitation } = invite.json();
  // Model an OIDC recovery request already claimed before switching the deployment policy.
  await ctx.db.write((tx) =>
    tx.query('UPDATE invitations SET claimed_at=$1,recovery_issuer=$2,recovery_subject=$3 WHERE id=$4', [
      ctx.now(),
      school.issuer,
      'older-recovery-claim',
      invitation,
    ]),
  );
  const recovery = await app.inject({
    method: 'POST',
    url: `/api/v1/admin/invitations/${invitation}/confirm-recovery`,
    headers,
    payload: { replaceIdentityId: backup!.id, reason: 'Handoff review' },
  });
  assert.equal(recovery.statusCode, 409);
  assert.equal(recovery.json().error.code, 'NO_IDENTITY');

  const patch = (id: string, state: 'active' | 'disabled') =>
    app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/accounts/${id}`,
      headers,
      payload: { expectedVersion: 1, state, roles: ['admin'], termEnd: null, reason: 'Handoff review' },
    });
  const rejected = await patch(backup!.user_id, 'disabled');
  assert.equal(rejected.statusCode, 409);
  assert.equal(rejected.json().error.code, 'TWO_ADMINS');
  assert.equal((await patch(pending, 'active')).json().error.code, 'NO_IDENTITY');
  const unchanged = await ctx.db.read((tx) =>
    tx.required<{ version: number; state: string }>('SELECT version,state FROM users WHERE id=$1', [
      backup!.user_id,
    ]),
  );
  assert.deepEqual(unchanged, { version: 1, state: 'active' });

  await ctx.db.write((tx) => addIdentity(tx, legacyAdmin, githubIssuer, '34567890'));
  assert.equal((await patch(backup!.user_id, 'disabled')).statusCode, 200);
});
