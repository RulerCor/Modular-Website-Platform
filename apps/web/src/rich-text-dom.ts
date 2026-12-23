import {
  externalRichTarget,
  richMarks,
  richText,
  type DraftRichText,
  type DraftRun,
  type RichMark,
  type RichTarget,
} from './rich-text';

const marker = '#rich-target=';
const skip = 'script,style,template,noscript,iframe,object,embed,svg,math,img,video,audio';
const inlineTags = { bold: 'strong', italic: 'em', underline: 'u', strike: 's', code: 'code' } as const;
const flowTags = 'p,div,h1,h2,h3,h4,h5,h6,blockquote,ul,ol,pre,section,article,header,footer,table,td,th';
type ResolveLink = (href: string) => RichTarget | undefined;

export function editorHref(target: RichTarget) {
  return target.type === 'external' ? target.url : marker + encodeURIComponent(JSON.stringify(target));
}
export function editorTarget(href: string) {
  if (href.startsWith(marker)) {
    try {
      return JSON.parse(decodeURIComponent(href.slice(marker.length))) as RichTarget;
    } catch {
      return undefined;
    }
  }
  return externalRichTarget(href);
}

function inlines(nodes: Iterable<ChildNode>, link: ResolveLink) {
  const runs: DraftRun[] = [];
  function read(node: ChildNode, marks: RichMark[], target: RichTarget | undefined, depth: number) {
    if (depth > 48) throw new Error('too deeply nested');
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.textContent || '').replaceAll('\u00a0', ' ');
      if (!text) return;
      const last = runs.at(-1);
      if (
        last?.type === 'text' &&
        (last.marks || []).join() === marks.join() &&
        JSON.stringify(last.target) === JSON.stringify(target)
      )
        last.text += text;
      else runs.push({ type: 'text', text, ...(marks.length && { marks }), ...(target && { target }) });
    }
    if (!(node instanceof HTMLElement) || node.matches(`${skip},ul,ol`)) return;
    if (node.matches('br')) {
      runs.push({ type: 'break' });
      return;
    }
    const styles = node.style;
    const decoration = styles.textDecoration + ' ' + styles.textDecorationLine;
    const next = new Set(marks);
    if (node.matches('b,strong') || styles.fontWeight === 'bold' || Number(styles.fontWeight) >= 600)
      next.add('bold');
    if (node.matches('i,em') || /^italic|^oblique/.test(styles.fontStyle)) next.add('italic');
    if (node.matches('u') || decoration.includes('underline')) next.add('underline');
    if (node.matches('s,strike,del') || decoration.includes('line-through')) next.add('strike');
    if (node.matches('code')) next.add('code');
    const active = richMarks.filter((mark) => next.has(mark));
    const dest = node.matches('a') ? link(node.getAttribute('href') || '') : target;
    for (const child of node.childNodes) read(child, active, dest, depth + 1);
  }
  for (const node of nodes) read(node, [], undefined, 0);
  // Browsers use a terminal BR to give the caret a box on a blank line.
  if (runs.at(-1)?.type === 'break') runs.pop();
  return runs;
}

export function readRichDom(root: ParentNode, link: ResolveLink = editorTarget): DraftRichText {
  const result: DraftRichText = [];
  /* The v1 list model is flat. Nested pasted lists are emitted as subsequent list items,
     so their text is kept even though the indentation is not. */
  function listItems(list: HTMLElement, depth: number): DraftRun[][] {
    if (depth > 48) throw new Error('too deeply nested');
    return [...list.children]
      .filter((el) => el.matches('li'))
      .flatMap((li) => {
        const groups: DraftRun[][] = [];
        let loose: ChildNode[] = [];
        function flush() {
          const line = inlines(loose, link);
          if (line.length) groups.push(line);
          loose = [];
        }
        for (const child of li.childNodes) {
          if (child instanceof HTMLElement && child.matches('ul,ol')) {
            flush();
            groups.push(...listItems(child, depth + 1));
          } else if (child instanceof HTMLElement && child.matches('p,div')) {
            flush();
            groups.push(inlines(child.childNodes, link));
          } else loose.push(child);
        }
        flush();
        return groups.length ? groups : [[]];
      });
  }
  function flow(container: ParentNode, depth: number, quoted = false) {
    if (depth > 48) throw new Error('too deeply nested');
    let loose: ChildNode[] = [];
    const emit = (children: DraftRun[]) => result.push({ type: quoted ? 'quote' : 'paragraph', children });
    function flush() {
      const line = inlines(loose, link);
      if (line.some((run) => run.type === 'break' || run.text.trim())) emit(line);
      loose = [];
    }
    for (const child of container.childNodes) {
      if (!(child instanceof HTMLElement)) {
        loose.push(child);
        continue;
      }
      if (child.matches(skip)) continue;
      if (!child.matches(flowTags) && !child.querySelector(flowTags)) {
        loose.push(child);
        continue;
      }
      flush();
      const tag = child.tagName.toLowerCase();
      if (tag === 'ul' || tag === 'ol') {
        const items = listItems(child, depth + 1);
        const ordered = tag === 'ol',
          start = Number(child.getAttribute('start'));
        if (items.length)
          result.push({
            type: 'list',
            ordered,
            items,
            ...(ordered && Number.isInteger(start) && start > 1 && start <= 100000 && { start }),
          });
      } else if (tag === 'blockquote') {
        if (child.querySelector(flowTags)) flow(child, depth + 1, true);
        else result.push({ type: 'quote', children: inlines(child.childNodes, link) });
      } else if (/^h[1-6]$/.test(tag)) {
        const level = Math.min(4, Math.max(2, Number(tag[1]))) as 2 | 3 | 4;
        result.push({ type: 'heading', level, children: inlines(child.childNodes, link) });
      } else if (child.querySelector(flowTags) || !child.matches('p,div,pre,td,th'))
        flow(child, depth + 1, quoted);
      else if (tag === 'pre') {
        for (const text of (child.textContent || '').split(/\r?\n/))
          emit(text ? [{ type: 'text', text, marks: ['code'] }] : []);
      } else emit(inlines(child.childNodes, link));
    }
    flush();
  }
  flow(root, 0);
  return result;
}

export function richDom(content: DraftRichText) {
  function append(parent: HTMLElement, line: DraftRun[]) {
    let anchor: HTMLAnchorElement | undefined;
    for (const run of line) {
      if (run.type === 'break') {
        anchor = undefined;
        parent.append(document.createElement('br'));
        continue;
      }
      let child: Node = document.createTextNode(run.text);
      for (const mark of run.marks || []) {
        const tag = document.createElement(inlineTags[mark]);
        tag.append(child);
        child = tag;
      }
      if (run.target) {
        const href = editorHref(run.target);
        if (!anchor || anchor.getAttribute('href') !== href) {
          anchor = document.createElement('a');
          anchor.setAttribute('href', href);
          parent.append(anchor);
        }
        anchor.append(child);
      } else {
        anchor = undefined;
        parent.append(child);
      }
    }
    if (line.at(-1)?.type !== 'text') parent.append(document.createElement('br'));
  }
  const root = document.createElement('div');
  for (const node of content) {
    if (node.type === 'list') {
      const list = node.ordered ? document.createElement('ol') : document.createElement('ul');
      if (list instanceof HTMLOListElement && node.start) list.start = node.start;
      for (const line of node.items) {
        const li = document.createElement('li');
        append(li, line);
        list.append(li);
      }
      root.append(list);
      continue;
    }
    const tag = document.createElement(
      node.type === 'heading' ? `h${node.level}` : node.type === 'quote' ? 'blockquote' : 'p',
    );
    append(tag, node.children);
    root.append(tag);
  }
  return root;
}

export function readRichPaste(html: string, text: string, link: ResolveLink): DraftRichText {
  if (html.length > 2000000 || text.length > 200000) throw new Error('too large');
  if (html) {
    // A template's content is inert: only explicitly recognized text and attributes are extracted.
    const template = document.createElement('template');
    template.innerHTML = html;
    const content = readRichDom(template.content, link);
    if (content.length) return content;
  }
  return text
    ? text
        .split(/\r\n?|\n/)
        .map((line) => ({ type: 'paragraph', children: line ? [{ type: 'text', text: line }] : [] }))
    : [];
}

export function fitsRichText(content: DraftRichText) {
  if (content.length > 160) return false;
  let total = 0;
  for (const node of content) {
    const lines = node.type === 'list' ? node.items : [node.children];
    if (lines.length > 100) return false;
    for (const line of lines) {
      if (line.length > 256) return false;
      total += line.length + 1;
    }
  }
  return total <= 2000 && richText(content).length <= 40000;
}
