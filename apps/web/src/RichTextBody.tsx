import { Fragment, type ReactNode } from 'react';
import { web } from './api';
import { externalRichTarget, type ProjectedRichText, type RichMark, type RichRun } from './rich-text';
import './rich-text.css';

const marks: Record<RichMark, 'strong' | 'em' | 'u' | 's' | 'code'> = {
  bold: 'strong',
  italic: 'em',
  underline: 'u',
  strike: 's',
  code: 'code',
};
function inline(runs: RichRun<{ href?: string }>[]) {
  const groups: { href?: string; children: ReactNode[] }[] = [];
  for (const run of runs) {
    if (run.type === 'break') {
      groups.push({ children: [<br key="break" />] });
      continue;
    }
    let text: ReactNode = run.text;
    for (const mark of new Set(run.marks)) {
      const Tag = marks[mark];
      if (Tag) text = <Tag>{text}</Tag>;
    }
    const href = run.href;
    const safe = href && (/^\/(?![/\\])[\x21-\x7e]*$/.test(href) || externalRichTarget(href));
    const last = groups.at(-1);
    if (safe && last?.href === href) last.children.push(text);
    else groups.push({ href: safe ? href : undefined, children: [text] });
  }
  return groups.map(({ href, children }, i) => {
    const text = children.map((child, j) => <Fragment key={j}>{child}</Fragment>);
    return href ? (
      <a key={i} href={web(href)}>
        {text}
      </a>
    ) : (
      <Fragment key={i}>{text}</Fragment>
    );
  });
}
export function RichTextBody({ content }: { content: ProjectedRichText }) {
  return (
    <div className="rich-prose">
      {content.map((node, i) => {
        if (node.type === 'list') {
          const List = node.ordered ? 'ol' : 'ul';
          return (
            <List key={i} start={node.ordered ? node.start : undefined}>
              {node.items.map((line, j) => (
                <li key={j}>{inline(line)}</li>
              ))}
            </List>
          );
        }
        const Tag =
          node.type === 'heading' ? (`h${node.level}` as const) : node.type === 'quote' ? 'blockquote' : 'p';
        return <Tag key={i}>{inline(node.children)}</Tag>;
      })}
    </div>
  );
}
