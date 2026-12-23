import { useId } from 'react';
import { useApi } from './api';

type Issue =
  | { code: 'missing-home' | 'site-quarantined'; severity: 'blocker' }
  | { code: 'broken-navigation'; severity: 'warning'; documentId: string; label: string; field: string }
  | { code: 'missing-article-cover'; severity: 'warning'; documentId: string; label: string; path: string };

export function SiteChecks({ documentHref }: { documentHref?: (documentId: string) => string } = {}) {
  const heading = useId();
  const report = useApi<{ items: Issue[] }>('/editor/launch-checks');
  return (
    <section className="stack" aria-labelledby={heading}>
      <h2 id={heading}>上线检查</h2>
      <p>检查当前公开版本，不检查草稿或外链是否可访问。</p>
      {report.error ? (
        <p role="alert">{report.error.message}</p>
      ) : !report.value ? (
        <p role="status">正在检查…</p>
      ) : report.value.items.length === 0 ? (
        <p role="status">未发现首页、导航或文章封面问题。</p>
      ) : (
        <ul>
          {report.value.items.map((issue) => {
            switch (issue.code) {
              case 'missing-home':
                return <li key={issue.code}>待上线：请发布首页。</li>;
              case 'site-quarantined':
                return <li key={issue.code}>公开站点已隔离，恢复后可重新检查。</li>;
              default: {
                const nav = issue.code === 'broken-navigation';
                const href = documentHref?.(issue.documentId);
                return (
                  <li key={`${issue.documentId}:${nav ? issue.field : issue.code}`}>
                    {nav
                      ? `${issue.field.startsWith('header.') ? '页首' : '页尾'}导航目标不可用：`
                      : '建议补充文章封面：'}
                    {href ? <a href={href}>{issue.label}</a> : issue.label}
                  </li>
                );
              }
            }
          })}
        </ul>
      )}
    </section>
  );
}
