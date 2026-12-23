import { z } from 'zod';
import { iso, uuid } from '../core/shared.js';
import type { Settings } from '../core/config.js';
import { channelIds, channelList, collectionIds } from './reusable.js';

export const kind = z.enum([
  'page',
  'post',
  'season',
  'profile',
  'resource',
  'category',
  'action',
  'menu',
  'site',
]);
export type Kind = z.infer<typeof kind>;
export const routable: Kind[] = ['page', 'post', 'season', 'profile', 'resource'];
export const safeUrl = z
  .url({ protocol: /^https$/ })
  .max(2048)
  .refine((v) => {
    try {
      const u = new URL(v);
      return !u.username && !u.password && u.protocol === 'https:';
    } catch {
      return false;
    }
  }, '外链应为不带凭据的 HTTPS 地址');
const title = z.string().trim().max(160);
const summary = z.string().trim().max(1000).default('');
const label = z.string().trim().min(1).max(80);
const tags = z.array(z.string().trim().min(1).max(36)).max(20).default([]);
const id = uuid.optional();
const slug = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .max(96)
  .optional();
const collection = z.enum(['home', 'posts', 'seasons', 'members', 'resources']);
export const link = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('internal'), id: uuid }),
  z.strictObject({ type: z.literal('collection'), name: collection }),
  z.strictObject({ type: z.literal('external'), url: safeUrl }),
  z.strictObject({ type: z.literal('action'), id: uuid }),
]);
export type Link = z.infer<typeof link>;
const button = z.strictObject({ label, target: link });
const coordinate = z.number().min(0).max(1);
const image = z.strictObject({
  assetId: uuid,
  alt: summary,
  caption: summary,
  decorative: z.boolean().default(false),
  focus: z.strictObject({ x: coordinate, y: coordinate }).optional(),
});
const frame = {
  id: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,64}$/)
    .optional()
    .transform((v) => v ?? crypto.randomUUID()),
  schemaVersion: z.literal(1).default(1),
  hidden: z.boolean().default(false),
};
const heading = title.default('');
const richInline = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('text'),
    text: z.string().min(1).max(40000),
    marks: z
      .array(z.enum(['bold', 'italic', 'underline', 'strike', 'code']))
      .max(5)
      .optional(),
    target: link.optional(),
  }),
  z.strictObject({ type: z.literal('break') }),
]);
const richLine = z.array(richInline).max(256);
const richNode = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('paragraph'), children: richLine }),
  z.strictObject({
    type: z.literal('heading'),
    level: z.union([z.literal(2), z.literal(3), z.literal(4)]),
    children: richLine,
  }),
  z.strictObject({ type: z.literal('quote'), children: richLine }),
  z.strictObject({
    type: z.literal('list'),
    ordered: z.boolean(),
    start: z.number().int().min(1).max(100000).optional(),
    items: z.array(richLine).min(1).max(100),
  }),
]);
export type RichNode = z.infer<typeof richNode>;
export type RichInline = z.infer<typeof richInline>;

export function richLines(content: RichNode[]) {
  return content.flatMap((node, i) =>
    node.type === 'list'
      ? node.items.map((line, j) => ({ line, path: `${i}.items.${j}` }))
      : [{ line: node.children, path: `${i}.children` }],
  );
}
export function richText(content: RichNode[]) {
  return richLines(content)
    .map(({ line }) => line.map((run) => (run.type === 'text' ? run.text : '\n')).join(''))
    .join('\n');
}
const richContent = z
  .array(richNode)
  .max(160)
  .superRefine((content, ctx) => {
    const lines = richLines(content);
    if (
      lines.reduce((total, { line }) => total + line.length + 1, 0) > 2000 ||
      richText(content).length > 40000
    )
      ctx.addIssue({ code: 'custom', message: '富文本正文过长或格式过多' });
  })
  .default([]);
const block = z.discriminatedUnion('type', [
  z.strictObject({
    ...frame,
    type: z.literal('hero'),
    heading,
    body: summary,
    image: image.optional(),
    buttons: z.array(button).max(2).default([]),
    tone: z.enum(['light', 'dark']).default('dark'),
  }),
  z.strictObject({
    ...frame,
    type: z.literal('text'),
    heading,
    body: z.string().max(40000).default(''),
    style: z.enum(['paragraph', 'quote', 'list', 'code']).default('paragraph'),
    links: z.array(button).max(24).default([]),
    image: image.optional(),
    side: z.enum(['left', 'right']).default('left'),
  }),
  z.strictObject({
    ...frame,
    type: z.literal('rich-text'),
    heading,
    content: richContent,
    image: image.optional(),
  }),
  z.strictObject({
    ...frame,
    type: z.literal('gallery'),
    heading,
    images: z.array(image).max(12).default([]),
  }),
  z.strictObject({ ...frame, type: z.literal('cards'), heading, ids: z.array(uuid).max(3).default([]) }),
  z.strictObject({ ...frame, type: z.literal('collection'), heading, ids: collectionIds }),
  z.strictObject({ ...frame, type: z.literal('channels'), heading, channelIds }),
  z.strictObject({
    ...frame,
    type: z.literal('posts'),
    heading,
    mode: z.enum(['all', 'current', 'fixed', 'assigned']).default('all'),
    seasonId: id,
    categoryId: id,
    limit: z.number().int().min(1).max(12).default(3),
    more: z.boolean().default(true),
  }),
  z.strictObject({
    ...frame,
    type: z.literal('action'),
    actionId: id,
    style: z.enum(['primary', 'secondary']).default('primary'),
  }),
  z.strictObject({
    ...frame,
    type: z.literal('facts'),
    heading,
    entries: z
      .array(
        z.strictObject({
          title: label,
          date: z.iso.date().optional(),
          detail: summary,
          value: z.number().optional(),
          unit: label.optional(),
          method: summary,
          source: safeUrl.optional(),
        }),
      )
      .max(60)
      .default([]),
  }),
  z.strictObject({
    ...frame,
    type: z.literal('resources'),
    heading,
    tag: label.optional(),
    seasonId: id,
    limit: z.number().int().min(1).max(12).default(6),
  }),
  z.strictObject({
    ...frame,
    type: z.literal('members'),
    heading,
    seasonId: id,
    group: label.optional(),
    limit: z.number().int().min(1).max(50).default(12),
  }),
]);
const blocks = z.array(block).max(100).default([]);
const common = {
  title: heading,
  summary,
  slug,
  coverId: id,
  language: z.enum(['zh-CN', 'en']).default('zh-CN'),
};
const menuNode = z.strictObject({ label, target: link });
const menu = z
  .array(
    z.strictObject({
      label,
      target: link.optional(),
      children: z.array(menuNode).max(12).default([]),
      hidden: z.boolean().default(false),
    }),
  )
  .max(16)
  .default([]);
const slot = z.enum(['custom', 'home', 'about', 'partners', 'join', 'privacy', 'resources', 'members']);
const participation = z.strictObject({ seasonId: uuid, group: label, role: label, contribution: summary });
export const profileDraft = z.strictObject({
  kind: z.literal('profile'),
  title: heading,
  slug,
  summary,
  portraitId: id,
  role: heading,
  skills: tags,
  alumni: z.boolean().default(false),
  seasons: z.array(participation).max(40).default([]),
  highlights: z.array(uuid).max(24).default([]),
});
export const draft = z.discriminatedUnion('kind', [
  z.strictObject({
    ...common,
    kind: z.literal('page'),
    slot: slot.default('custom'),
    template: z.enum(['standard', 'event', 'collection']).default('standard'),
    blocks,
  }),
  z.strictObject({
    ...common,
    kind: z.literal('post'),
    byline: heading,
    eventDate: z.iso.date().optional(),
    categoryId: id,
    seasonId: id,
    targetPageId: id,
    tags,
    blocks,
  }),
  z.strictObject({
    ...common,
    kind: z.literal('season'),
    externalKey: label.optional(),
    starts: z.iso.date().optional(),
    ends: z.iso.date().optional(),
    blocks,
    robots: z
      .array(z.strictObject({ title: label, version: label, description: summary, imageId: id }))
      .max(30)
      .default([]),
    events: z
      .array(
        z.strictObject({
          title: label,
          date: z.iso.date(),
          level: label,
          result: summary,
          source: safeUrl,
          verifiedOn: z.iso.date(),
        }),
      )
      .max(60)
      .default([]),
  }),
  profileDraft,
  z.strictObject({
    ...common,
    kind: z.literal('resource'),
    visibility: z.enum(['public', 'team']).default('team'),
    versionLabel: heading,
    category: heading,
    tags,
    seasonId: id,
    license: heading,
    credit: heading,
    expiresAt: iso.optional(),
    source: z
      .discriminatedUnion('type', [
        z.strictObject({ type: z.literal('file'), assetId: uuid }),
        z.strictObject({ type: z.literal('external'), url: safeUrl }),
      ])
      .optional(),
  }),
  z.strictObject({
    kind: z.literal('action'),
    title: heading,
    url: safeUrl.optional(),
    purpose: z.enum(['join', 'partnership', 'other']).default('other'),
    startsAt: iso.optional(),
    endsAt: iso.optional(),
    enabled: z.boolean().default(false),
    closedText: label.default('暂未开放'),
  }),
  z.strictObject({ kind: z.literal('category'), title: heading }),
  z.strictObject({ kind: z.literal('menu'), title: heading.default('站点导航'), header: menu, footer: menu }),
  z.strictObject({
    kind: z.literal('site'),
    title: heading,
    summary,
    teamNumber: label.optional(),
    contact: z.email().optional(),
    logoId: id,
    channels: channelList(link),
    theme: z
      .string()
      .regex(/^[a-z0-9-]{1,40}$/)
      .default('default'),
    locale: z.enum(['zh-CN', 'en']).default('zh-CN'),
    timeZone: z
      .string()
      .refine((v) => {
        try {
          new Intl.DateTimeFormat('zh', { timeZone: v });
          return true;
        } catch {
          return false;
        }
      })
      .default('Asia/Shanghai'),
  }),
]);
export type Draft = z.infer<typeof draft>;
export type Block = z.infer<typeof block>;
export type Button = z.infer<typeof button>;
export type AssetScope = Kind | 'file-public' | 'file-team';
export type DraftOf<K extends Kind> = Extract<Draft, { kind: K }>;
export const slotPath = {
  home: '/',
  about: '/about',
  partners: '/partners',
  join: '/join',
  privacy: '/privacy',
  resources: '/resources',
  members: '/members',
};
export function pathFor(data: Draft, id: string) {
  if (data.kind === 'menu' || data.kind === 'category' || data.kind === 'action' || data.kind === 'site')
    return null;
  if (data.kind === 'page' && data.slot !== 'custom') return slotPath[data.slot];
  const base = { page: 'p', post: 'posts', profile: 'members', season: 'seasons', resource: 'resources' }[
    data.kind
  ];
  return `/${base}/${data.slug || id.slice(0, 12)}`;
}
export function enabled(kind: Kind, config: Settings) {
  if (kind === 'season') return config.features.seasons;
  if (kind === 'profile') return config.features.members;
  if (kind === 'resource') return config.features.resources;
  return true;
}
export function enabledContent(data: { kind: Kind; slot?: string | null }, config: Settings) {
  if (data.kind === 'page' && (data.slot === 'members' || data.slot === 'resources'))
    return config.features[data.slot];
  return enabled(data.kind, config);
}
export const acceptsPosts = (d: Draft) =>
  d.kind === 'page' && d.blocks.some((b) => !b.hidden && b.type === 'posts' && b.mode === 'assigned');
export interface Ref {
  id: string;
  path: string;
  allowed: Kind[];
}
export interface AssetUse {
  id: string;
  path: string;
  scope: AssetScope;
  alt?: string;
  decorative?: boolean;
}
/** The same graph drives publishing checks, usage reports and anonymous file access. */
export function references(d: Draft, includeHidden = false) {
  const refs: Ref[] = [],
    assets: AssetUse[] = [];
  const collections = new Set<string>();
  const ref = (id: string | undefined, path: string, ...allowed: Kind[]) => {
    if (id) refs.push({ id, path, allowed });
  };
  const media = (id: string | undefined, path: string, alt?: string, decorative?: boolean) => {
    if (id) assets.push({ id, path, scope: d.kind, alt, decorative });
  };
  const target = (l: Link | undefined, path: string) => {
    if (l?.type === 'internal') ref(l.id, path, ...routable);
    if (l?.type === 'action') ref(l.id, path, 'action');
    if (l?.type === 'collection') collections.add(l.name);
  };
  if ('coverId' in d) media(d.coverId, 'coverId');
  if ('seasonId' in d) ref(d.seasonId, 'seasonId', 'season');
  if (d.kind === 'site') {
    media(d.logoId, 'logoId');
    d.channels?.forEach((channel, i) => {
      const path = `channels.${i}`;
      media(channel.qrId, `${path}.qrId`, channel.qrAlt || `${channel.label}二维码`);
      target(channel.target, `${path}.target`);
    });
  }
  if (d.kind === 'post') {
    ref(d.targetPageId, 'targetPageId', 'page');
    ref(d.categoryId, 'categoryId', 'category');
  }
  if (d.kind === 'season') d.robots.forEach((r, i) => media(r.imageId, `robots.${i}.imageId`));
  if (d.kind === 'profile') {
    media(d.portraitId, 'portraitId');
    d.seasons.forEach((s, i) => ref(s.seasonId, `seasons.${i}`, 'season'));
    d.highlights.forEach((id, i) => ref(id, `highlights.${i}`, 'post', 'page', 'resource'));
  }
  if (d.kind === 'resource' && d.source?.type === 'file')
    assets.push({
      id: d.source.assetId,
      path: 'source',
      scope: d.visibility === 'public' ? 'file-public' : 'file-team',
    });
  if (d.kind === 'menu')
    for (const area of ['header', 'footer'] as const)
      d[area].forEach((m, i) => {
        if (m.hidden && !includeHidden) return;
        target(m.target, `${area}.${i}`);
        m.children.forEach((c, j) => target(c.target, `${area}.${i}.children.${j}`));
      });
  if ('blocks' in d)
    d.blocks.forEach((b, i) => {
      if (b.hidden && !includeHidden) return;
      const p = `blocks.${i}`;
      if ('seasonId' in b) ref(b.seasonId, `${p}.seasonId`, 'season');
      if (b.type === 'posts') ref(b.categoryId, `${p}.categoryId`, 'category');
      if (b.type === 'cards') b.ids.forEach((id, j) => ref(id, `${p}.ids.${j}`, ...routable));
      if (b.type === 'collection')
        b.ids.forEach((id, j) => ref(id, `${p}.ids.${j}`, 'page', 'post', 'resource'));
      if (b.type === 'action') ref(b.actionId, `${p}.actionId`, 'action');
      if (b.type === 'hero' || b.type === 'text') {
        if (b.image) media(b.image.assetId, `${p}.image`, b.image.alt, b.image.decorative);
        (b.type === 'hero' ? b.buttons : b.links).forEach((l, j) => target(l.target, `${p}.links.${j}`));
      }
      if (b.type === 'rich-text') {
        if (b.image) media(b.image.assetId, `${p}.image`, b.image.alt, b.image.decorative);
        for (const { line, path } of richLines(b.content))
          line.forEach((run, j) => {
            if (run.type === 'text') target(run.target, `${p}.content.${path}.${j}.target`);
          });
      }
      if (b.type === 'gallery')
        b.images.forEach((img, j) => media(img.assetId, `${p}.images.${j}`, img.alt, img.decorative));
    });
  return { refs, assets, collections };
}
