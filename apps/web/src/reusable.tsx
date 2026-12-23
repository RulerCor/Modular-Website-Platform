import { useState } from 'react';
import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react';
import { web, type Link, type Media } from './api';
import './reusable.css';

export type ChannelDraft = {
  id: string;
  label: string;
  note?: string;
  target?: { type: string; url?: string; id?: string };
  email?: string;
  qrId?: string;
  qrAlt?: string;
  footer?: boolean;
};
export type ChannelView = {
  id: string;
  label: string;
  note: string;
  link: Link | null;
  qr: Media | null;
  footer: boolean;
};
export type ReusableOption = { id: string; title: string };

function Choice({
  label,
  value,
  options,
  onChange,
  empty = '不使用',
}: {
  label: string;
  value: string;
  options: ReusableOption[];
  onChange: (value: string) => void;
  empty?: string;
}) {
  return (
    <label>
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{empty}</option>
        {value && !options.some((item) => item.id === value) && (
          <option value={value}>当前选项（不可用）</option>
        )}
        {options.map((item) => (
          <option key={item.id} value={item.id}>
            {item.title}
          </option>
        ))}
      </select>
    </label>
  );
}
function OrderButtons({
  label,
  index,
  count,
  move,
  remove,
}: {
  label: string;
  index: number;
  count: number;
  move: (offset: number) => void;
  remove: () => void;
}) {
  return (
    <div className="row sort">
      <button className="icon" aria-label={`上移 ${label}`} disabled={!index} onClick={() => move(-1)}>
        <ArrowUp />
      </button>
      <button
        className="icon"
        aria-label={`下移 ${label}`}
        disabled={index === count - 1}
        onClick={() => move(1)}
      >
        <ArrowDown />
      </button>
      <button className="icon" aria-label={`移除 ${label}`} onClick={remove}>
        <Trash2 />
      </button>
    </div>
  );
}
function reorder<T>(items: T[], index: number, offset: number): T[] {
  const result = [...items];
  const [item] = result.splice(index, 1);
  result.splice(index + offset, 0, item!);
  return result;
}
function ChannelFields({
  channel,
  set,
  images,
  actions,
}: {
  channel: ChannelDraft;
  set: (p: Partial<ChannelDraft>) => void;
  images: ReusableOption[];
  actions: ReusableOption[];
}) {
  const initial = channel.email ? 'email' : channel.target?.type || '';
  const [mode, setMode] = useState(initial);
  function switchTo(type: string) {
    setMode(type);
    set({ email: undefined, target: undefined });
  }
  return (
    <div className="fields">
      <label>
        渠道名称
        <input value={channel.label} maxLength={80} onChange={(e) => set({ label: e.target.value })} />
      </label>
      <label>
        说明（可选）
        <input value={channel.note || ''} maxLength={280} onChange={(e) => set({ note: e.target.value })} />
      </label>
      <label>
        入口类型
        <select value={mode} onChange={(e) => switchTo(e.target.value)}>
          <option value="">不放链接／仅二维码</option>
          <option value="external">外部链接</option>
          <option value="email">公开邮箱</option>
          <option value="action">已有的限时入口</option>
        </select>
      </label>
      {mode === 'external' && (
        <label>
          HTTPS 地址
          <input
            type="url"
            value={channel.target?.url || ''}
            onChange={(e) =>
              set({ target: e.target.value ? { type: 'external', url: e.target.value } : undefined })
            }
          />
        </label>
      )}
      {mode === 'email' && (
        <label>
          公开邮箱
          <input
            type="email"
            value={channel.email || ''}
            onChange={(e) => set({ email: e.target.value || undefined })}
          />
        </label>
      )}
      {mode === 'action' && (
        <Choice
          label="选择已发布的限时入口"
          value={channel.target?.id || ''}
          options={actions}
          onChange={(id) => set({ target: id ? { type: 'action', id } : undefined })}
        />
      )}
      <Choice
        label="二维码（已授权用于站点的图片）"
        value={channel.qrId || ''}
        options={images}
        onChange={(id) => set({ qrId: id || undefined })}
      />
      {channel.qrId && (
        <label>
          二维码替代说明
          <input
            maxLength={160}
            value={channel.qrAlt || ''}
            onChange={(e) => set({ qrAlt: e.target.value })}
          />
        </label>
      )}
      <label className="row">
        <input
          type="checkbox"
          checked={!!channel.footer}
          onChange={(e) => set({ footer: e.target.checked })}
        />{' '}
        在全站页脚显示
      </label>
    </div>
  );
}
function channelId() {
  // getRandomValues is also available when an editor runs an HTTP preview on localhost.
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 15) | 64;
  b[8] = (b[8]! & 63) | 128;
  const h = Array.from(b, (n) => n.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
export function ChannelEditor({
  channels,
  change,
  images,
  actions,
}: {
  channels: ChannelDraft[];
  change: (channels: ChannelDraft[]) => void;
  images: ReusableOption[];
  actions: ReusableOption[];
}) {
  return (
    <fieldset className="stack reusable-fields">
      <legend>公共联系方式与二维码</legend>
      <p className="dim">
        发布站点设置后，页脚和引用这些渠道的页面一起更新。没有链接或二维码的渠道不会公开。
      </p>
      {channels.map((channel, i) => (
        <div className="editRow stack" key={channel.id}>
          <div className="split">
            <strong>{channel.label || `渠道 ${i + 1}`}</strong>
            <OrderButtons
              label={channel.label || `渠道 ${i + 1}`}
              index={i}
              count={channels.length}
              move={(offset) => change(reorder(channels, i, offset))}
              remove={() => change(channels.filter((_, j) => j !== i))}
            />
          </div>
          <ChannelFields
            channel={channel}
            images={images}
            actions={actions}
            set={(patch) => change(channels.map((item, j) => (i === j ? { ...item, ...patch } : item)))}
          />
        </div>
      ))}
      <div>
        <button
          className="btn outline"
          disabled={channels.length >= 12}
          onClick={() => change([...channels, { id: channelId(), label: '新渠道' }])}
        >
          ＋ 新增渠道
        </button>
      </div>
    </fieldset>
  );
}
export function ReferenceOrder({
  selected,
  options,
  limit,
  change,
  label,
  empty,
}: {
  selected: string[];
  options: ReusableOption[];
  limit: number;
  change: (ids: string[]) => void;
  label: string;
  empty?: string;
}) {
  return (
    <div className="stack reusable-order">
      {selected.length > 0 && (
        <ol>
          {selected.map((id, i) => {
            const title = options.find((item) => item.id === id)?.title || '不可用的条目';
            return (
              <li key={id}>
                <div className="split">
                  <span>{title}</span>
                  <OrderButtons
                    label={title}
                    index={i}
                    count={selected.length}
                    move={(offset) => change(reorder(selected, i, offset))}
                    remove={() => change(selected.filter((x) => x !== id))}
                  />
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {selected.length < limit && (
        <Choice
          label={label}
          value=""
          options={options.filter((item) => !selected.includes(item.id))}
          empty={empty || '请选择'}
          onChange={(id) => id && change([...selected, id])}
        />
      )}
    </div>
  );
}
export function ChannelsView({ channels }: { channels: ChannelView[] }) {
  if (!channels.length) return null;
  return (
    <ul className="reusable-channels">
      {channels.map((channel) => (
        <li key={channel.id}>
          {channel.link?.href ? (
            <a href={web(channel.link.href)}>{channel.label}</a>
          ) : (
            <strong>{channel.label}</strong>
          )}
          {channel.link && !channel.link.href && channel.link.closedText && (
            <span className="dim">{channel.link.closedText}</span>
          )}
          {channel.note && <p>{channel.note}</p>}
          {channel.qr && (
            <img
              src={channel.qr.url}
              alt={channel.qr.alt}
              title={channel.qr.credit || undefined}
              width="148"
              height="148"
              loading="lazy"
            />
          )}
        </li>
      ))}
    </ul>
  );
}
