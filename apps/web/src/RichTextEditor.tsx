import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from 'react';
import { Bold, Italic, Link2, List, ListOrdered, Quote, Strikethrough, Underline } from 'lucide-react';
import { labels, web } from './api';
import { editorHref, editorTarget, fitsRichText, readRichDom, readRichPaste, richDom } from './rich-text-dom';
import { externalRichTarget, richCollections, type DraftRichText, type RichTarget } from './rich-text';
import './rich-text.css';

type LinkDoc = { id: string; title: string; kind: string; path: string | null };
const formatting = [
  ['bold', '粗体', Bold],
  ['italic', '斜体', Italic],
  ['underline', '下划线', Underline],
  ['strikeThrough', '删除线', Strikethrough],
  ['insertUnorderedList', '项目符号列表', List],
  ['insertOrderedList', '编号列表', ListOrdered],
] as const;
const limit = '正文过长或格式过多，请分成多个富文本区块。';
const collectionPath = (name: string) => (name === 'home' ? '/' : `/${name}`);

export function RichTextEditor({
  value,
  onChange,
  docs,
  features,
  disabled = false,
}: {
  value: DraftRichText;
  onChange: (next: DraftRichText) => void;
  docs: LinkDoc[];
  features: Record<string, boolean>;
  disabled?: boolean;
}) {
  const id = useId();
  const editor = useRef<HTMLDivElement>(null);
  const range = useRef<Range | null>(null);
  const last = useRef<DraftRichText | undefined>(undefined);
  const composing = useRef(false);
  const linkSelect = useRef<HTMLSelectElement>(null);
  const [active, setActive] = useState<string[]>([]);
  const [notice, setNotice] = useState('');
  const [linkForm, setLinkForm] = useState<{
    option: string;
    url: string;
    text: string;
    hasSelection: boolean;
    hasLink: boolean;
  }>();

  useLayoutEffect(() => {
    if (JSON.stringify(value) !== JSON.stringify(last.current)) {
      editor.current!.replaceChildren(...richDom(value).childNodes);
      last.current = value;
      range.current = null;
    }
  }, [value]);
  useLayoutEffect(() => {
    if (linkForm) linkSelect.current?.focus();
  }, [!!linkForm]);

  function refreshSelection() {
    const selection = window.getSelection();
    if (!selection?.rangeCount || !editor.current?.contains(selection.getRangeAt(0).commonAncestorContainer))
      return;
    range.current = selection.getRangeAt(0).cloneRange();
    const el =
      selection.anchorNode instanceof Element ? selection.anchorNode : selection.anchorNode?.parentElement;
    const block = el?.closest('h2,h3,h4,blockquote')?.tagName.toLowerCase() || 'p';
    const next = [
      block,
      ...formatting.filter(([key]) => document.queryCommandState(key)).map(([key]) => key),
    ];
    if (el?.closest('a[href]')) next.push('link');
    setActive((previous) => (previous.join() === next.join() ? previous : next));
  }
  useEffect(() => {
    document.addEventListener('selectionchange', refreshSelection);
    return () => document.removeEventListener('selectionchange', refreshSelection);
  }, []);

  function restore(selection = range.current) {
    const el = editor.current!;
    el.focus({ preventScroll: true });
    const safe =
      selection && el.contains(selection.commonAncestorContainer) ? selection : document.createRange();
    if (safe !== selection) {
      safe.selectNodeContents(el);
      safe.collapse(false);
    }
    const browser = window.getSelection();
    browser?.removeAllRanges();
    browser?.addRange(safe);
  }
  function sync() {
    if (disabled || composing.current) return;
    const el = editor.current!;
    let content: DraftRichText | undefined;
    try {
      content = readRichDom(el);
    } catch {
      // Treat an unexpectedly deep browser tree like any other size limit.
    }
    if (!content || !fitsRichText(content)) {
      el.replaceChildren(...richDom(last.current || []).childNodes);
      restore(null);
      setNotice(limit);
      return;
    }
    if (JSON.stringify(content) !== JSON.stringify(last.current)) {
      last.current = content;
      setNotice('');
      onChange(content);
    }
    refreshSelection();
  }
  function command(name: string, arg?: string) {
    restore();
    document.execCommand(name, false, arg);
    sync();
  }
  function resolvePastedLink(href: string) {
    if (!href) return;
    if ((href.startsWith('/') && !href.startsWith('//')) || /^https?:\/\//i.test(href)) {
      try {
        const url = new URL(href, location.origin);
        if (url.origin === location.origin && !url.username && !url.password && !url.search && !url.hash) {
          const path = url.pathname.replace(/\/$/, '');
          const doc = docs.find((item) => item.path && web(item.path).replace(/\/$/, '') === path);
          if (doc) return { type: doc.kind === 'action' ? 'action' : 'internal', id: doc.id } as const;
          const name = richCollections.find(
            (choice) => web(collectionPath(choice)).replace(/\/$/, '') === path,
          );
          if (name && features[name] !== false) return { type: 'collection', name } as const;
        }
      } catch {
        // Other paste content remains usable even when a URL is malformed.
      }
    }
    return externalRichTarget(href);
  }
  function paste(e: ClipboardEvent<HTMLDivElement>) {
    e.preventDefault();
    try {
      const content = readRichPaste(
        e.clipboardData.getData('text/html'),
        e.clipboardData.getData('text/plain'),
        resolvePastedLink,
      );
      if (!fitsRichText(content)) {
        setNotice(limit);
        return;
      }
      if (content.length) {
        // The command participates in native undo; HTML is serialized only from fresh, allowlisted DOM nodes.
        document.execCommand('insertHTML', false, richDom(content).innerHTML);
        sync();
      } else if (e.clipboardData.files.length || e.clipboardData.getData('text/html')) {
        setNotice('请用下方的素材选择器添加图片。');
      }
    } catch {
      setNotice(limit);
    }
  }
  function openLink() {
    if (linkForm) {
      setLinkForm(undefined);
      restore();
      return;
    }
    const selection = range.current;
    const start = selection?.startContainer;
    const element = start instanceof Element ? start : start?.parentElement;
    const anchor = element?.closest('a[href]');
    let target: RichTarget | undefined;
    if (anchor && selection?.collapsed) {
      const ln = document.createRange();
      ln.selectNodeContents(anchor);
      range.current = ln;
      target = editorTarget(anchor.getAttribute('href') || '');
    }
    setLinkForm({
      option:
        target && target.type !== 'external'
          ? target.type === 'collection'
            ? target.name
            : target.id
          : 'external',
      url: target?.type === 'external' ? target.url : '',
      text: '',
      hasSelection: !!range.current && !range.current.collapsed,
      hasLink: !!anchor,
    });
  }
  function applyLink() {
    if (!linkForm) return;
    const name = richCollections.find((item) => item === linkForm.option);
    const doc = docs.find((item) => item.id === linkForm.option);
    const target: RichTarget | undefined = name
      ? { type: 'collection', name }
      : doc
        ? { type: doc.kind === 'action' ? 'action' : 'internal', id: doc.id }
        : externalRichTarget(linkForm.url);
    if (!target) {
      setNotice('请输入不带账号密码的 HTTPS 地址。');
      return;
    }
    if (!linkForm.hasSelection && !linkForm.text.trim()) {
      setNotice('请输入链接显示文字。');
      return;
    }
    setNotice('');
    if (linkForm.hasSelection) command('createLink', editorHref(target));
    else {
      const anchor = document.createElement('a');
      anchor.href = editorHref(target);
      anchor.textContent = linkForm.text.trim();
      command('insertHTML', anchor.outerHTML);
    }
    setLinkForm(undefined);
  }
  function keyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (!e.nativeEvent.isComposing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      refreshSelection();
      openLink();
    }
  }
  function button(label: string, key: string, action: () => void, children: React.ReactNode) {
    return (
      <button
        type="button"
        key={key}
        title={label}
        aria-label={label}
        aria-pressed={active.includes(key)}
        onMouseDown={(e) => e.preventDefault()}
        onClick={action}
      >
        {children}
      </button>
    );
  }

  return (
    <div className="rich-editor">
      <span id={`${id}-label`}>正文</span>
      <div className="rich-tools" role="group" aria-label="正文格式">
        {(['p', 'h2', 'h3', 'h4'] as const).map((tag, i) =>
          button(
            i ? `标题 ${i + 1}` : '正文段落',
            tag,
            () => command('formatBlock', tag),
            i ? `H${i + 1}` : '¶',
          ),
        )}
        {formatting.map(([key, title, Icon]) => button(title, key, () => command(key), <Icon size={17} />))}
        {button(
          '引用',
          'blockquote',
          () => command('formatBlock', active.includes('blockquote') ? 'p' : 'blockquote'),
          <Quote size={17} />,
        )}
        {button('链接', 'link', openLink, <Link2 size={17} />)}
      </div>
      {linkForm && (
        <div
          className="rich-link"
          role="group"
          aria-label="正文链接设置"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              setLinkForm(undefined);
              setNotice('');
              restore();
            }
            if (e.key === 'Enter' && e.target instanceof HTMLInputElement && !e.nativeEvent.isComposing) {
              e.preventDefault();
              applyLink();
            }
          }}
        >
          <label>
            链接目标
            <select
              ref={linkSelect}
              value={linkForm.option}
              onChange={(e) => setLinkForm({ ...linkForm, option: e.target.value })}
            >
              <option value="external">外部网址</option>
              {richCollections
                .filter((name) => features[name] !== false || name === linkForm.option)
                .map((name) => (
                  <option key={name} value={name} disabled={features[name] === false}>
                    {labels[name] || '首页'}
                  </option>
                ))}
              {docs.map((doc) => (
                <option key={doc.id} value={doc.id}>
                  {doc.title}
                </option>
              ))}
              {linkForm.option !== 'external' &&
                !richCollections.some((name) => name === linkForm.option) &&
                !docs.some((doc) => doc.id === linkForm.option) && (
                  <option value={linkForm.option} disabled>
                    原目标（不可用）
                  </option>
                )}
            </select>
          </label>
          {linkForm.option === 'external' && (
            <label>
              外链地址
              <input
                type="url"
                placeholder="https://"
                value={linkForm.url}
                onChange={(e) => setLinkForm({ ...linkForm, url: e.target.value })}
              />
            </label>
          )}
          {!linkForm.hasSelection && (
            <label>
              显示文字
              <input
                value={linkForm.text}
                onChange={(e) => setLinkForm({ ...linkForm, text: e.target.value })}
              />
            </label>
          )}
          <div className="row">
            <button type="button" onClick={applyLink}>
              应用链接
            </button>
            {linkForm.hasLink && (
              <button
                type="button"
                onClick={() => {
                  command('unlink');
                  setLinkForm(undefined);
                }}
              >
                移除链接
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setLinkForm(undefined);
                setNotice('');
                restore();
              }}
            >
              取消
            </button>
          </div>
        </div>
      )}
      <div
        ref={editor}
        className="rich-prose rich-input"
        contentEditable={!disabled}
        suppressContentEditableWarning
        role="textbox"
        aria-disabled={disabled}
        aria-multiline="true"
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-help`}
        onFocus={() => document.execCommand('defaultParagraphSeparator', false, 'p')}
        onClick={(e) => {
          if (e.target instanceof Element && e.target.closest('a')) e.preventDefault();
        }}
        onInput={sync}
        onPaste={paste}
        onDrop={(e) => e.preventDefault()}
        onKeyDown={keyDown}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
          sync();
        }}
      />
      <small id={`${id}-help`}>可粘贴带格式的文字。图片请从下方已核准的素材中选择。</small>
      {notice && (
        <small className="rich-notice" role="status">
          {notice}
        </small>
      )}
    </div>
  );
}
