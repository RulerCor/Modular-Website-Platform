import { entries, usable, type Catalog } from './snapshot.js';
import type { Link } from '../editor/model.js';

type LaunchIssue =
  | { code: 'missing-home' | 'site-quarantined'; severity: 'blocker' }
  | { code: 'broken-navigation'; severity: 'warning'; documentId: string; label: string; field: string }
  | { code: 'missing-article-cover'; severity: 'warning'; documentId: string; label: string; path: string };

/** Inspect the released menu before the public view drops unavailable targets. */
export function launchChecks(c: Catalog): { items: LaunchIssue[] } {
  if (c.control.quarantined) return { items: [{ code: 'site-quarantined', severity: 'blocker' }] };
  const items: LaunchIssue[] = [];
  const hasHome = entries(c, 'page').some((e) => e.path === '/');
  if (!hasHome) items.push({ code: 'missing-home', severity: 'blocker' });

  const hasSeasons = entries(c, 'season').length > 0;
  function available(target: Link) {
    switch (target.type) {
      case 'internal':
        return Boolean(c.entries.get(target.id)?.path);
      case 'action':
        // Closed/scheduled actions intentionally render with a status instead of a link.
        return c.entries.get(target.id)?.data.kind === 'action';
      case 'collection':
        if (target.name === 'home') return hasHome;
        if (target.name === 'posts') return true;
        if (target.name === 'seasons') return c.features.seasons && hasSeasons;
        return c.features[target.name];
      case 'external':
        // No claim about reachability without checking the destination.
        return true;
    }
  }
  const menu = entries(c, 'menu')[0];
  if (menu) {
    const inspect = (target: Link, label: string, field: string) => {
      if (!available(target))
        items.push({ code: 'broken-navigation', severity: 'warning', documentId: menu.id, label, field });
    };
    for (const area of ['header', 'footer'] as const)
      menu.data[area].forEach((node, index) => {
        if (node.hidden) return;
        if (node.target) inspect(node.target, node.label, `${area}.${index}`);
        node.children.forEach((child, i) =>
          inspect(child.target, child.label, `${area}.${index}.children.${i}`),
        );
      });
  }
  for (const e of entries(c, 'post'))
    if (e.path && !(e.data.coverId && usable(c, e.data.coverId, 'post')))
      items.push({
        code: 'missing-article-cover',
        severity: 'warning',
        documentId: e.id,
        label: e.data.title,
        path: e.path,
      });
  return { items };
}
