import { apiPrefix } from '../core/shared.js';
import {
  richText,
  type Block,
  type Button,
  type DraftOf,
  type Kind,
  type Link,
  type RichInline,
} from '../editor/model.js';
import { actionView, entries, usable, type Catalog, type Entry } from './snapshot.js';

function image(c: Catalog, kind: Kind, id?: string, alt?: string, decorative = false) {
  if (!id) return null;
  const asset = usable(c, id, kind);
  if (!asset && !c.preview) return null;
  const base = c.preview ? `${apiPrefix}/editor/assets/${id}/preview` : `${apiPrefix}/media/${id}`;
  return {
    url: `${base}/web`,
    thumbnail: `${base}/thumb`,
    alt: decorative ? '' : alt || asset?.alt || '',
    credit: asset?.credit || '',
    decorative,
  };
}
function brief(c: Catalog, id?: string | null) {
  const e = id && c.entries.get(id);
  return e ? { id: e.id, title: e.data.title, path: e.path } : null;
}
function common(c: Catalog, row: Entry) {
  const d = row.data;
  const assetId = 'coverId' in d ? d.coverId : d.kind === 'profile' ? d.portraitId : undefined;
  // Derive, never persist: hiding or replacing the source block also updates the automatic excerpt.
  let summary = 'summary' in d ? d.summary : '';
  if (!summary && d.kind === 'post') {
    for (const b of d.blocks) {
      if (b.hidden) continue;
      const text = b.type === 'text' ? b.body : b.type === 'rich-text' ? richText(b.content) : '';
      if (text.trim()) {
        summary = Array.from(text.trim()).slice(0, 160).join('');
        break;
      }
    }
  }
  return {
    id: row.id,
    kind: d.kind,
    title: d.title,
    path: row.path,
    revision: row.revision,
    summary,
    publishedAt: row.first_publication,
    updatedAt: row.last_publication,
    cover: image(c, d.kind, assetId),
    language: 'language' in d ? d.language : undefined,
  };
}
export function card(c: Catalog, e: Entry) {
  const item = common(c, e);
  const d = e.data;
  switch (d.kind) {
    case 'post':
      return {
        ...item,
        byline: d.byline || entries(c, 'site')[0]?.data.title || undefined,
        category: brief(c, d.categoryId),
        season: brief(c, d.seasonId),
        eventDate: d.eventDate,
        tags: d.tags,
      };
    case 'season':
      return { ...item, starts: d.starts, ends: d.ends, current: e.id === c.currentSeason };
    case 'profile':
      return {
        ...item,
        role: d.role,
        alumni: d.alumni,
        skills: d.skills,
        seasons: d.seasons.flatMap((s) => {
          const season = brief(c, s.seasonId);
          return season ? [{ season, group: s.group, role: s.role, contribution: s.contribution }] : [];
        }),
      };
    case 'resource': {
      const f = d.source?.type === 'file' ? c.assets.get(d.source.assetId) : null;
      return {
        ...item,
        visibility: d.visibility,
        tags: d.tags,
        category: d.category,
        versionLabel: d.versionLabel,
        license: d.license,
        credit: d.credit,
        season: brief(c, d.seasonId),
        expiresAt: d.expiresAt,
        source: d.source?.type,
        download: `${apiPrefix}/resources/${e.id}/download`,
        externalHost: d.source?.type === 'external' ? new URL(d.source.url).hostname : undefined,
        file: f ? { size: f.size_bytes, sha256: f.sha256, mime: f.mime } : null,
      };
    }
    default:
      return item;
  }
}
function linkView(c: Catalog, link?: Link) {
  if (!link) return null;
  switch (link.type) {
    case 'external':
      return { type: 'external', href: link.url };
    case 'internal': {
      const target = c.entries.get(link.id);
      return target?.path ? { type: 'internal', href: target.path } : null;
    }
    case 'action':
      return actionView(c, link.id);
    case 'collection': {
      const name = link.name;
      if (name !== 'home' && name !== 'posts' && !c.features[name]) return null;
      if (name === 'home' && !entries(c, 'page').some((row) => row.path === '/')) return null;
      if (name === 'seasons' && !entries(c, 'season').length) return null;
      return { type: 'internal', href: name === 'home' ? '/' : `/${name}` };
    }
  }
}
function channels(c: Catalog, site: DraftOf<'site'> | undefined) {
  return (site?.channels ?? []).flatMap((channel) => {
    const link = channel.email
      ? { type: 'email', href: `mailto:${encodeURIComponent(channel.email).replace(/%40/g, '@')}` }
      : linkView(c, channel.target);
    const qr = image(c, 'site', channel.qrId, channel.qrAlt || `${channel.label}二维码`);
    return link || qr
      ? [{ id: channel.id, label: channel.label, note: channel.note, link, qr, footer: channel.footer }]
      : [];
  });
}
function buttons(c: Catalog, links: Button[]) {
  return links.flatMap((l) => {
    const target = linkView(c, l.target);
    return target ? [{ ...target, label: l.label }] : [];
  });
}
export function navigation(c: Catalog, d: DraftOf<'menu'>) {
  function area(list: typeof d.header) {
    return list
      .filter((m) => !m.hidden)
      .flatMap((m) => {
        const target = linkView(c, m.target);
        const children = buttons(c, m.children);
        return target || children.length ? [{ label: m.label, target, children }] : [];
      });
  }
  return { header: area(d.header), footer: area(d.footer) };
}
function blockView(c: Catalog, e: Entry, b: Block): unknown {
  const base = {
    id: b.id,
    type: b.type,
    schemaVersion: b.schemaVersion,
    heading: 'heading' in b ? b.heading : undefined,
  };
  if (b.hidden) return null;
  switch (b.type) {
    case 'hero':
    case 'text': {
      const img = b.image && image(c, e.data.kind, b.image.assetId, b.image.alt, b.image.decorative);
      const style =
        b.type === 'hero'
          ? { tone: b.tone, buttons: buttons(c, b.buttons) }
          : { side: b.side, style: b.style, links: buttons(c, b.links) };
      return {
        ...base,
        body: b.body,
        ...style,
        image: img ? { ...img, caption: b.image?.caption, focus: b.image?.focus } : null,
      };
    }
    case 'rich-text': {
      const img = b.image && image(c, e.data.kind, b.image.assetId, b.image.alt, b.image.decorative);
      const inline = (line: RichInline[]) =>
        line.map((run) => {
          if (run.type === 'break') return run;
          const { target, ...text } = run;
          const href = linkView(c, target)?.href;
          return href ? { ...text, href } : text;
        });
      return {
        ...base,
        content: b.content.map((node) =>
          node.type === 'list'
            ? { ...node, items: node.items.map(inline) }
            : { ...node, children: inline(node.children) },
        ),
        image: img ? { ...img, caption: b.image?.caption, focus: b.image?.focus } : null,
      };
    }
    case 'gallery': {
      const images = b.images.flatMap((i) => {
        const img = image(c, e.data.kind, i.assetId, i.alt, i.decorative);
        return img ? [{ ...img, caption: i.caption, focus: i.focus }] : [];
      });
      return images.length ? { ...base, images } : null;
    }
    case 'cards': {
      const items = b.ids.flatMap((id) => {
        const item = c.entries.get(id);
        return item ? [card(c, item)] : [];
      });
      return items.length ? { ...base, items } : null;
    }
    case 'collection': {
      const items = b.ids.flatMap((id) => {
        const item = c.entries.get(id);
        return item?.path &&
          item.id !== e.id &&
          (item.data.kind === 'page' ||
            item.data.kind === 'post' ||
            (item.data.kind === 'resource' && item.data.visibility === 'public'))
          ? [card(c, item)]
          : [];
      });
      return items.length ? { ...base, items } : null;
    }
    case 'channels': {
      const available = channels(c, entries(c, 'site')[0]?.data);
      const items = b.channelIds.length
        ? b.channelIds.flatMap((id) => available.filter((item) => item.id === id))
        : available;
      return items.length ? { ...base, channels: items } : null;
    }
    case 'action': {
      const action = actionView(c, b.actionId);
      return action ? { ...base, action, style: b.style } : null;
    }
    case 'facts':
      return { ...base, entries: b.entries };
    case 'posts': {
      const season =
        e.data.kind === 'season'
          ? e.id
          : b.mode === 'current'
            ? c.currentSeason
            : b.mode === 'fixed'
              ? b.seasonId
              : undefined;
      if ((b.mode === 'current' || b.mode === 'fixed') && (!season || !c.entries.has(season))) return null;
      if (b.categoryId && !c.entries.has(b.categoryId)) return null;
      const items = entries(c, 'post')
        .filter(
          (p) =>
            (!b.categoryId || b.categoryId === p.data.categoryId) &&
            (!season || p.data.seasonId === season) &&
            (b.mode !== 'assigned' || p.data.targetPageId === e.id),
        )
        .slice(0, b.limit)
        .map((row) => card(c, row));
      return items.length
        ? {
            ...base,
            items,
            more: b.more,
            filter: {
              categoryId: b.categoryId,
              seasonId: season,
              targetPageId: b.mode === 'assigned' ? e.id : undefined,
            },
          }
        : null;
    }
    case 'resources': {
      if (!c.features.resources || (b.seasonId && !c.entries.has(b.seasonId))) return null;
      const items = entries(c, 'resource')
        .filter(
          (r) => (!b.tag || r.data.tags.includes(b.tag)) && (!b.seasonId || b.seasonId === r.data.seasonId),
        )
        .slice(0, b.limit)
        .map((row) => card(c, row));
      return items.length || e.path === '/resources'
        ? { ...base, items, filter: { tag: b.tag, seasonId: b.seasonId } }
        : null;
    }
    case 'members': {
      if (!c.features.members) return null;
      const items = entries(c, 'profile')
        .filter((r) => matchesProfile(c, r.data, b.seasonId, b.group))
        .slice(0, b.limit)
        .map((row) => card(c, row));
      return items.length || e.path === '/members'
        ? { ...base, items, filter: { group: b.group, seasonId: b.seasonId } }
        : null;
    }
  }
}
export function matchesProfile(c: Catalog, d: DraftOf<'profile'>, season?: string, group?: string) {
  return (
    (!season && !group) ||
    d.seasons.some(
      (s) => c.entries.has(s.seasonId) && (!season || s.seasonId === season) && (!group || s.group === group),
    )
  );
}
export function detail(c: Catalog, e: Entry) {
  const d = e.data;
  const info = card(c, e);
  if ('blocks' in d) {
    const blocks = d.blocks.map((b) => blockView(c, e, b)).filter(Boolean);
    if (d.kind === 'page') return { ...info, slot: d.slot, template: d.template, blocks };
    if (d.kind === 'post') {
      const related = entries(c, 'post')
        .filter(
          (p) =>
            p.id !== e.id &&
            ((d.seasonId && p.data.seasonId === d.seasonId) || p.data.categoryId === d.categoryId),
        )
        .slice(0, 3)
        .map((row) => card(c, row));
      return { ...info, blocks, related };
    }
    return {
      ...info,
      blocks,
      externalKey: d.externalKey,
      events: d.events,
      robots: d.robots.map(({ imageId, ...r }) => ({ ...r, image: image(c, d.kind, imageId) })),
    };
  }
  if (d.kind === 'profile')
    return {
      ...info,
      highlights: d.highlights.flatMap((id) => {
        const target = c.entries.get(id);
        return target ? [card(c, target)] : [];
      }),
    };
  if (d.kind === 'menu') return navigation(c, d);
  if (d.kind === 'action') return actionView(c, e.id);
  if (d.kind === 'site')
    return {
      title: d.title,
      summary: d.summary,
      theme: d.theme,
      contact: d.contact,
      logo: image(c, 'site', d.logoId),
      channels: channels(c, d),
      teamNumber: d.teamNumber,
      locale: d.locale,
      timeZone: d.timeZone,
    };
  return info;
}
export function site(c: Catalog) {
  const config = entries(c, 'site')[0],
    menu = entries(c, 'menu')[0];
  return {
    site: config ? detail(c, config) : null,
    siteRevision: config?.revision ?? 0,
    navigation: menu ? navigation(c, menu.data) : { header: [], footer: [] },
    navigationRevision: menu?.revision ?? 0,
    currentSeason: brief(c, c.currentSeason),
    categories: entries(c, 'category').map((x) => brief(c, x.id)),
  };
}
export function textMatches(e: Entry, q?: string) {
  if (!q) return true;
  const d = e.data;
  const fields = [d.title, 'summary' in d ? d.summary : '', 'tags' in d ? d.tags.join(' ') : ''];
  if (d.kind === 'profile') fields.push(d.role, ...d.skills);
  if (d.kind === 'resource') fields.push(d.category, d.versionLabel, d.license, d.credit);
  if ('blocks' in d)
    for (const b of d.blocks) {
      if (b.hidden) continue;
      if (b.type === 'text' || b.type === 'hero') fields.push(b.heading, b.body);
      if (b.type === 'rich-text') fields.push(b.heading, richText(b.content).replace(/\s+/g, ' '));
    }
  return fields.join(' ').toLocaleLowerCase().includes(q.toLocaleLowerCase());
}
