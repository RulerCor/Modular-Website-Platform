import * as oidc from 'openid-client';
import { z } from 'zod';
import type { Settings, OidcConfig } from '../core/config.js';

export const githubIssuer = 'https://github.com';

export interface Flow {
  redirect: string;
  state: string;
  nonce: string;
  verifier: string;
}
export interface Provider {
  id: string;
  issuer: string;
  label: string;
  authorize(flow: Flow): Promise<string>;
  subject(flow: Flow, url: URL): Promise<string>;
}
async function authorizationParams(flow: Flow) {
  return {
    redirect_uri: flow.redirect,
    state: flow.state,
    response_type: 'code',
    code_challenge_method: 'S256',
    code_challenge: await oidc.calculatePKCECodeChallenge(flow.verifier),
  };
}

export function githubProvider(keys: NonNullable<Settings['github']>, send: typeof fetch = fetch): Provider {
  return {
    id: 'github',
    issuer: githubIssuer,
    label: 'GitHub',
    async authorize(flow) {
      const params = new URLSearchParams({ client_id: keys.clientId, ...(await authorizationParams(flow)) });
      return `https://github.com/login/oauth/authorize?${params}`;
    },
    async subject(flow, url) {
      const body = new URLSearchParams({
        client_id: keys.clientId,
        client_secret: keys.clientSecret,
        code: z.string().min(1).parse(url.searchParams.get('code')),
        redirect_uri: flow.redirect,
        code_verifier: flow.verifier,
      });
      const result = await send('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: { accept: 'application/json' },
        body,
        signal: AbortSignal.timeout(10000),
        redirect: 'error',
      });
      if (!result.ok) throw new Error('GitHub 暂不可用');
      const { access_token } = z.object({ access_token: z.string().min(1) }).parse(await result.json());
      const user = await send('https://api.github.com/user', {
        signal: AbortSignal.timeout(10000),
        redirect: 'error',
        headers: {
          authorization: `Bearer ${access_token}`,
          accept: 'application/vnd.github+json',
          'user-agent': 'Modular-Website-Platform',
        },
      });
      if (!user.ok) throw new Error('无法确认 GitHub 身份');
      return String(z.object({ id: z.number().int().positive() }).parse(await user.json()).id);
    },
  };
}

export function oidcProvider(settings: OidcConfig, mockFetch?: oidc.CustomFetch): Provider {
  let config: Promise<oidc.Configuration> | undefined;
  const get = () =>
    (config ??= oidc
      .discovery(
        new URL(settings.issuer),
        settings.clientId,
        settings.clientSecret,
        settings.clientAuth === 'client_secret_post'
          ? oidc.ClientSecretPost(settings.clientSecret)
          : oidc.ClientSecretBasic(settings.clientSecret),
        {
          execute: [oidc.enableNonRepudiationChecks],
          timeout: 10,
          ...(mockFetch ? { [oidc.customFetch]: mockFetch } : {}),
        },
      )
      .catch((e) => {
        config = undefined;
        throw e;
      }));
  return {
    id: settings.id,
    label: settings.label,
    issuer: settings.issuer,
    async authorize(flow) {
      return oidc.buildAuthorizationUrl(await get(), {
        ...(await authorizationParams(flow)),
        scope: 'openid',
        nonce: flow.nonce,
      }).href;
    },
    async subject(flow, url) {
      const tokens = await oidc.authorizationCodeGrant(await get(), url, {
        pkceCodeVerifier: flow.verifier,
        expectedState: flow.state,
        expectedNonce: flow.nonce,
        idTokenExpected: true,
      });
      return z.string().min(1).max(300).parse(tokens.claims()?.sub);
    },
  };
}
export function providers(config: Settings) {
  const list: Provider[] =
    config.deploymentIdentityPolicy === 'github-only' ? [] : config.oidc.map((c) => oidcProvider(c));
  if (config.github) list.push(githubProvider(config.github));
  if (new Set(list.map((p) => p.issuer)).size !== list.length) throw new Error('身份来源的签发者必须唯一');
  return new Map(list.map((p) => [p.id, p]));
}
