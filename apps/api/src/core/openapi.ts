import type { SwaggerTransformObject } from '@fastify/swagger';
import { apiPrefix } from './shared.js';

// Zod supplies the actual validation schemas. These wire DTOs describe the projections returned by
// the read API (not database models); deduplicate the sizeable page/block input union for generators.
type Schema = Record<string, unknown>;
const str = { type: 'string' },
  int = { type: 'integer' },
  bool = { type: 'boolean' },
  uuid = { ...str, format: 'uuid' },
  date = { ...str, format: 'date-time' };
const choices = (...values: string[]) => ({ ...str, enum: values });
const list = (items: Schema) => ({ type: 'array', items });
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const nullable = (schema: Schema) => ({ anyOf: [schema, { type: 'null' }] });
const obj = (properties: Record<string, Schema> = {}, required: string[] = []) => ({
  type: 'object',
  properties,
  ...(required.length ? { required } : {}),
});
const page = (items: Schema, other: Record<string, Schema> = {}) =>
  obj({ page: int, limit: int, total: int, pages: int, items: list(items), ...other }, [
    'items',
    'page',
    'limit',
  ]);
const strings = list(str),
  stamp = nullable(date),
  path = nullable(str),
  idOrNull = nullable(uuid),
  pointer = nullable(int);
const brief = obj({ id: uuid, title: str, path }, ['id', 'title', 'path']);
const coordinate = { type: 'number', minimum: 0, maximum: 1 };
const image = obj(
  {
    url: str,
    thumbnail: str,
    alt: str,
    decorative: bool,
    credit: str,
    caption: str,
    focus: obj({ x: coordinate, y: coordinate }),
  },
  ['url', 'alt'],
);
const features = obj({ seasons: bool, resources: bool, members: bool }, ['seasons', 'resources', 'members']);
const roles = list(choices('admin', 'publisher', 'archivist', 'editor', 'member', 'contributor'));
const identity = obj({ id: uuid, issuer: str, subject: str, created_at: date }, ['id', 'issuer']);
const link = obj({
  type: str,
  href: path,
  label: str,
  status: str,
  closedText: str,
  opensAt: date,
  closesAt: date,
});
const nav = list(obj({ label: str, target: nullable(link), children: list(link) }, ['label', 'children']));
const channel = obj(
  { id: uuid, label: str, note: str, link: nullable(link), qr: nullable(image), footer: bool },
  ['id', 'label', 'note', 'link', 'qr', 'footer'],
);
const richRun = {
  oneOf: [
    obj({ type: choices('break') }, ['type']),
    obj(
      {
        type: choices('text'),
        text: str,
        marks: list(choices('bold', 'italic', 'underline', 'strike', 'code')),
        href: str,
      },
      ['type', 'text'],
    ),
  ],
};
const richLine = list(richRun);
const richNode = {
  oneOf: [
    obj({ type: choices('paragraph', 'quote'), children: richLine }, ['type', 'children']),
    obj({ type: choices('heading'), level: { type: 'integer', enum: [2, 3, 4] }, children: richLine }, [
      'type',
      'level',
      'children',
    ]),
    obj({ type: choices('list'), ordered: bool, start: int, items: list(richLine) }, [
      'type',
      'ordered',
      'items',
    ]),
  ],
};
const docState = {
  id: uuid,
  version: int,
  draft: pointer,
  released: pointer,
  path,
  state: choices('draft', 'changed', 'published', 'withdrawn', 'locked'),
  review: choices('none', 'editing', 'submitted', 'returned'),
};
const binary = { type: 'string', format: 'binary' };
const asset = {
  id: uuid,
  version: int,
  filename: str,
  mime: str,
  size_bytes: int,
  sha256: str,
  media_type: choices('image', 'file'),
  alt: str,
  credit: str,
  season_id: idOrNull,
  status: choices('pending', 'approved', 'revoked'),
  scopes: strings,
  expires_at: stamp,
  created_at: date,
};
const usage = obj({ documentId: uuid, path, title: str, revision: int, live: bool, field: str });
const member = {
  id: uuid,
  code: str,
  version: int,
  archived: bool,
  updated_at: date,
  record: ref('MemberRecord'),
};
const file = obj({ size: int, mime: str, sha256: str }, ['size', 'mime', 'sha256']);
const provider = obj({ id: str, label: str }, ['id', 'label']);
const card = {
  id: uuid,
  title: str,
  kind: str,
  path,
  summary: str,
  revision: int,
  cover: nullable(image),
  publishedAt: date,
  updatedAt: date,
  language: str,
  role: str,
  skills: strings,
  alumni: bool,
  seasons: list(obj({ season: brief, group: str, role: str, contribution: str })),
  starts: str,
  ends: str,
  current: bool,
  tags: strings,
  category: { anyOf: [str, brief, { type: 'null' }] },
  season: nullable(brief),
  byline: str,
  eventDate: str,
  visibility: choices('public', 'team'),
  license: str,
  versionLabel: str,
  source: choices('file', 'external'),
  credit: str,
  download: str,
  externalHost: str,
  file: nullable(file),
  expiresAt: date,
};
const cardRequired = [
  'id',
  'title',
  'kind',
  'path',
  'summary',
  'revision',
  'publishedAt',
  'updatedAt',
  'cover',
];
const block = obj(
  {
    id: str,
    type: str,
    schemaVersion: int,
    heading: str,
    body: str,
    style: str,
    side: str,
    tone: str,
    image: nullable(image),
    images: list(image),
    items: list(ref('Card')),
    channels: list(channel),
    content: list(richNode),
    action: link,
    buttons: list(link),
    links: list(link),
    more: bool,
    filter: obj(),
    entries: list(obj()),
  },
  ['id', 'type', 'schemaVersion'],
);
const account = {
  id: uuid,
  label: str,
  roles,
  state: choices('active', 'disabled', 'pending'),
  term_end: stamp,
  version: int,
  created_at: date,
  identities: nullable(list(identity)),
};
const common: Record<string, Schema> = {
  Problem: obj(
    { error: obj({ code: str, message: str, requestId: str, fields: {} }, ['code', 'message', 'requestId']) },
    ['error'],
  ),
  Session: obj({ id: uuid, label: str, roles, termEnd: stamp, identities: list(identity) }, [
    'id',
    'label',
    'roles',
    'termEnd',
    'identities',
  ]),
  Account: obj(account, ['id', 'label', 'roles', 'state', 'version']),
  Asset: obj(
    {
      ...asset,
      affected: list(usage),
      reviews: list(
        obj({
          version: int,
          actor_id: idOrNull,
          occurred_at: date,
          scopes: strings,
          evidence: str,
          expires_at: date,
          people_status: str,
        }),
      ),
    },
    ['id', 'filename', 'size_bytes', 'mime', 'sha256', 'version', 'status'],
  ),
  Member: obj(
    {
      ...member,
      profile: nullable(
        obj({
          id: uuid,
          draft: pointer,
          released: pointer,
          version: int,
          data: ref('Draft'),
          grants: list(
            obj({ rev: int, evidence: str, expires_at: date, approved_by: idOrNull, revoked: bool }),
          ),
        }),
      ),
    },
    ['id', 'code', 'version', 'record', 'archived'],
  ),
  MemberSummary: obj(
    {
      id: uuid,
      code: str,
      name: str,
      version: int,
      standing: str,
      group: str,
      role: str,
      profileId: idOrNull,
      archived: bool,
    },
    ['id', 'code', 'name', 'standing', 'archived'],
  ),
  Document: obj(
    {
      ...docState,
      kind: str,
      online: bool,
      locked: bool,
      updated_at: date,
      updated_by: idOrNull,
      first_publication: stamp,
      last_publication: stamp,
      title: str,
      feedback: path,
      data: ref('Draft'),
      liveData: nullable(ref('Draft')),
      aliases: strings,
    },
    ['id', 'kind', 'state', 'version'],
  ),
  CommandResult: obj({ ...docState, action: str, replayed: bool }, [
    ...Object.keys(docState),
    'action',
    'replayed',
  ]),
  Preview: obj(
    {
      version: int,
      revision: int,
      errors: list(obj({ field: str, message: str })),
      changedFields: strings,
      affected: list(brief),
      preview: nullable(obj()),
      simulatedHome: nullable(ref('Content')),
    },
    ['version', 'revision', 'errors', 'preview'],
  ),
  Card: obj(card, cardRequired),
  Content: obj(
    {
      ...card,
      blocks: list(block),
      related: list(ref('Card')),
      slot: str,
      template: str,
      externalKey: str,
      events: list(obj()),
      robots: list(obj()),
      highlights: list(ref('Card')),
    },
    cardRequired,
  ),
  Site: obj(
    {
      site: nullable(
        obj({
          title: str,
          summary: str,
          contact: str,
          theme: str,
          teamNumber: str,
          locale: str,
          timeZone: str,
          logo: nullable(image),
          channels: list(channel),
        }),
      ),
      siteRevision: int,
      features,
      navigation: obj({ header: nav, footer: nav }),
      navigationRevision: int,
      currentSeason: nullable(brief),
      categories: list(brief),
    },
    ['site', 'navigation', 'currentSeason', 'features'],
  ),
  Resources: page(ref('Card'), {
    facets: obj({ categories: strings, tags: strings, languages: strings, licenses: strings }),
  }),
  Profiles: page(ref('Card'), { facets: obj({ groups: strings, skills: strings }) }),
};
const bodyFor: Record<string, Schema> = {
  'get /': obj({ api: str, spec: str, ready: str, links: { type: 'object', additionalProperties: str } }, [
    'api',
    'spec',
    'links',
  ]),
  'get /health/live': obj({ ok: bool }),
  'get /health/ready': obj({ ready: bool }),
  'get /auth/providers': obj({ providers: list(provider), demo: bool }),
  'post /auth/{provider}/start': obj({ url: str }, ['url']),
  'get /auth/{provider}/callback': obj(
    { status: choices('signed_in', 'pending', 'linked', 'recovery_pending') },
    ['status'],
  ),
  'get /auth/me': ref('Session'),
  'delete /auth/identities/{id}': obj({ unlinked: bool }),
  'post /auth/logout': obj({ signedOut: bool }),
  'post /admin/invitations': obj({ id: uuid, code: str, expiresAt: date }, ['id', 'code', 'expiresAt']),
  'get /admin/invitations': obj({
    items: list(
      obj({
        id: uuid,
        label: str,
        roles,
        term_end: stamp,
        expires_at: date,
        revoked: bool,
        claimed_by: idOrNull,
        claimed_at: stamp,
        confirmed_at: stamp,
        recovery_user: idOrNull,
        recovery_issuer: path,
      }),
    ),
  }),
  'delete /admin/invitations/{id}': obj({ revoked: bool }),
  'post /admin/invitations/{id}/confirm-recovery': obj({ updated: bool }),
  'get /admin/accounts': page(ref('Account')),
  'patch /admin/accounts/{id}': ref('Account'),
  'delete /admin/accounts/{id}/sessions': obj({ ended: int }),
  'put /admin/freeze': obj({ frozen: bool }),
  'get /admin/audit': page(
    obj({
      seq: { anyOf: [str, int] },
      occurred_at: date,
      actor_id: idOrNull,
      action: str,
      target: str,
      detail: obj(),
    }),
  ),
  'get /editor/workspace': obj({
    roles,
    features,
    counts: list(obj({ kind: str, total: int, drafts: int, submitted: int })),
    current_season: idOrNull,
    season_version: int,
    frozen: bool,
    quarantined: bool,
  }),
  'get /editor/templates': obj({ items: list(obj({ key: str, label: str, tip: str, data: ref('Draft') })) }),
  'get /editor/attention': page(
    obj({ type: str, id: uuid, title: str, issue: str, expiresAt: date, field: str }),
  ),
  'get /editor/documents': page(ref('Document')),
  'post /editor/documents': ref('Document'),
  'get /editor/documents/{id}': ref('Document'),
  'put /editor/documents/{id}': ref('Document'),
  'post /editor/documents/{id}/copy': ref('Document'),
  'post /editor/documents/{id}/posts': ref('Document'),
  'get /editor/documents/{id}/history': page(
    obj({ rev: int, author_id: idOrNull, saved_at: date, released_at: stamp, title: str }),
  ),
  'get /editor/documents/{id}/history/{rev}': ref('Draft'),
  'get /editor/documents/{id}/preview': ref('Preview'),
  'post /editor/documents/{id}/commands': ref('CommandResult'),
  'put /editor/current-season': obj({ current_season: idOrNull, season_version: int }),
  'get /archive/members': page(ref('MemberSummary')),
  'post /archive/members': ref('Member'),
  'post /archive/import': obj({ verified: int, created: int }),
  'post /archive/export': obj({
    at: date,
    records: list(obj({ id: uuid, record: ref('MemberRecord'), archived: bool, updated_at: date })),
  }),
  'get /archive/members/{id}': ref('Member'),
  'put /archive/members/{id}': ref('Member'),
  'delete /archive/members/{id}': obj({ removed: bool }),
  'put /archive/members/{id}/archive': obj({ id: uuid, version: int, archived: bool }),
  'post /archive/members/{id}/profile': ref('Document'),
  'put /archive/members/{id}/consent': obj({ profileId: uuid, action: str }),
  'post /editor/assets': ref('Asset'),
  'get /editor/assets': page(ref('Asset')),
  'get /editor/assets/{id}': ref('Asset'),
  'get /editor/assets/{id}/usage': obj({ items: list(usage) }),
  'put /editor/assets/{id}/permission': ref('Asset'),
  'delete /editor/assets/{id}': obj({ removed: bool }),
  'get /site': ref('Site'),
  'get /resolve': ref('Content'),
  'get /posts': page(ref('Card')),
  'get /seasons': page(ref('Card')),
  'get /members': ref('Profiles'),
  'get /resources': ref('Resources'),
  'get /team/resources': ref('Resources'),
  'get /team/resolve': ref('Content'),
  'get /search': page(ref('Card')),
  'get /sitemap': obj({ urls: list(obj({ path: str, updatedAt: date })), collections: strings }),
  'get /capabilities': obj({ version: int, features, api: str, limits: obj(), formats: strings }),
};

interface Operation {
  operationId?: string;
  parameters?: Schema[];
  security?: Schema[];
  requestBody?: { required?: boolean; content: Record<string, { schema: Schema }> };
  responses: Record<string, Schema>;
}
interface Spec {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema> };
}
const response = (schema: Schema, mime = 'application/json', description = '成功') => ({
  description,
  content: { [mime]: { schema } },
});
const redirect = {
  description: '跳转至 Location 指定的地址',
  headers: { Location: { schema: str, description: '目标地址' } },
};
function extractInputs(spec: Spec) {
  const schemaOf = (path: string, method = 'post') =>
    spec.paths[apiPrefix + path]?.[method]?.requestBody?.content['application/json'];
  const schemas = spec.components.schemas;
  const draft = schemaOf('/editor/documents')!;
  schemas.Draft = draft.schema;
  const alternatives = draft.schema.oneOf as { properties: Record<string, Schema> }[];
  for (const choice of alternatives) {
    const blocks = choice.properties.blocks;
    if (!blocks) continue;
    schemas.ContentBlock ??= blocks.items as Schema;
    blocks.items = ref('ContentBlock');
  }
  draft.schema = ref('Draft');
  const put = schemaOf('/editor/documents/{id}', 'put')!;
  (put.schema.properties as Record<string, Schema>).data = ref('Draft');
  const createMember = schemaOf('/archive/members');
  if (createMember) {
    schemas.MemberRecord = createMember.schema;
    createMember.schema = ref('MemberRecord');
    const update = schemaOf('/archive/members/{id}', 'put')!;
    (update.schema.properties as Record<string, Schema>).record = ref('MemberRecord');
    const records = schemaOf('/archive/import')!.schema.properties as Record<string, Schema>;
    records.records!.items = ref('MemberRecord');
  } else {
    delete schemas.Member;
    delete schemas.MemberSummary;
  }
}
export const enhanceContract: SwaggerTransformObject = (input) => {
  if (!('openapiObject' in input)) return input.swaggerObject;
  const spec = input.openapiObject as unknown as Spec;
  Object.assign(spec.components.schemas, common);
  extractInputs(spec);
  for (const [url, methods] of Object.entries(spec.paths))
    for (const [method, op] of Object.entries(methods)) {
      const path = url.startsWith(apiPrefix) ? url.slice(apiPrefix.length) : url;
      const key = `${method} ${path}`;
      op.operationId =
        path === '/'
          ? 'getServiceIndex'
          : method +
            path.replace(/[^a-z0-9]+([a-z0-9])?/gi, (_, letter?: string) => letter?.toUpperCase() ?? '');
      if (method !== 'get') {
        op.parameters ??= [];
        op.parameters.push({
          name: 'X-Site-Request',
          in: 'header',
          description: '不带浏览器 Origin 时必填 1',
          schema: choices('1'),
        });
      }
      if (path.endsWith('/commands'))
        op.parameters!.push({
          name: 'Idempotency-Key',
          in: 'header',
          schema: { type: 'string', minLength: 1, maxLength: 100 },
        });
      if (key === 'post /editor/assets')
        op.requestBody = {
          required: true,
          content: { 'multipart/form-data': { schema: obj({ file: binary }, ['file']) } },
        };
      op.responses = {
        default: response(
          ref('Problem'),
          'application/json',
          '约定的错误结构，检查 HTTP 状态、error.code 和 requestId',
        ),
      };
      if (path.endsWith('/follow')) op.responses['302'] = redirect;
      else if (path.endsWith('/download') || path.endsWith('/review-file')) {
        op.responses['200'] = response(binary, 'application/octet-stream', '文件附件');
        if (path.endsWith('/download')) {
          op.responses['302'] = redirect;
          op.security = [{}, { session: [] }];
        }
      } else if (path.endsWith('/{variant}')) op.responses['200'] = response(binary, 'image/webp', '派生图');
      else {
        const body =
          bodyFor[key] ??
          (/^\/(team\/)?(pages|posts|seasons|resources|members)\/\{id\}$/.test(path)
            ? ref('Content')
            : undefined);
        if (!body) throw new Error(`缺失响应说明 ${key}`);
        op.responses['200'] = response(body);
      }
      if (path.endsWith('/resolve'))
        op.responses['301'] = {
          ...redirect,
          content: { 'application/json': { schema: obj({ redirect: str }) } },
        };
      if (path.endsWith('/callback')) op.responses['303'] = redirect;
      if (path === '/health/ready')
        op.responses['503'] = response(obj({ ready: bool }), 'application/json', '未就绪');
    }
  return input.openapiObject;
};
