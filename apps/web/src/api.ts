/// <reference types="vite/client" />
import { useEffect, useState } from 'react';
import type { ProjectedRichText } from './rich-text';
import type { ChannelView } from './reusable';
export type Reference = { id: string; title: string; path: string };
export type Link = { label: string; href?: string; closedText?: string };
export type Menu = { label: string; target: Link | null; children: Link[] };
export type Media = {
  url: string;
  alt: string;
  thumbnail: string;
  caption?: string;
  credit?: string;
  focus?: { x: number; y: number };
};
export type Site = {
  site: {
    teamNumber?: string;
    logo?: Media;
    contact?: string;
    title: string;
    summary: string;
    channels?: ChannelView[];
  } | null;
  navigation: { header: Menu[]; footer: Menu[] };
  features: Record<string, boolean>;
  categories: Reference[];
  currentSeason: Reference | null;
};
export type Account = { id: string; label: string; roles: string[] };
export type LoginMethods = { demo: boolean; providers: { label: string; id: string }[] };
export type Page<T> = {
  items: T[];
  total: number;
  page: number;
  pages: number;
  facets?: Record<string, string[]>;
};
export type Content = Reference & {
  kind: string;
  slot?: string;
  summary: string;
  publishedAt: string;
  updatedAt: string;
  cover?: Media;
  category?: Reference | string;
  tags?: string[];
  byline?: string;
  season?: Reference;
  current?: boolean;
  starts?: string;
  ends?: string;
  role?: string;
  skills?: string[];
  alumni?: boolean;
  seasons?: { season: Reference; group: string; role: string; contribution: string }[];
  robots?: { title: string; version: string; description: string; image?: Media }[];
  events?: { title: string; result: string; date: string; level: string; source: string }[];
  license?: string;
  credit?: string;
  visibility?: string;
  versionLabel?: string;
  download?: string;
  externalHost?: string;
  file?: { size: number; mime: string; sha256: string };
  blocks?: Block[];
  highlights?: Content[];
  related?: Content[];
};
export type Block = {
  id: string;
  type: string;
  heading?: string;
  body?: string;
  content?: ProjectedRichText;
  style?: string;
  buttons?: Link[];
  links?: Link[];
  action?: Link;
  items?: Content[];
  channels?: ChannelView[];
  image?: Media;
  images?: Media[];
  side?: string;
  more?: boolean;
  filter?: Record<string, string>;
  entries?: {
    title: string;
    value?: number;
    unit?: string;
    detail: string;
    date?: string;
    method?: string;
    source?: string;
  }[];
};
// Catalog paths stay site-relative. Only browser destinations use the Vite mount.
const base = import.meta.env.BASE_URL.slice(0, -1);
export const workspace = import.meta.env.MODE === 'workspace';
const pathname = location.pathname.replace(/\/+$/, '');
export const path =
  (pathname === base || pathname.startsWith(base + '/') ? pathname.slice(base.length) : pathname) || '/';
export function web(href: string) {
  if (!base || !href.startsWith('/') || href.startsWith('//') || href.startsWith('/api/')) return href;
  if (href === base || href.startsWith(base + '/') || href === '/manage') return href;
  return base + href;
}
export const query = new URLSearchParams(location.search);
export class RequestError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export async function api<T>(url: string, data?: unknown, method = 'POST', signal?: AbortSignal): Promise<T> {
  const res = await fetch('/api/v1' + url, {
    signal,
    cache: 'no-store',
    method: data === undefined ? 'GET' : method,
    headers:
      data === undefined || data instanceof FormData
        ? {}
        : { 'Content-Type': 'application/json', 'X-Site-Request': '1' },
    body: data instanceof FormData ? data : JSON.stringify(data),
  });
  if (
    res.redirected &&
    res.url.startsWith(location.origin + '/') &&
    !new URL(res.url).pathname.startsWith('/api/')
  ) {
    const destination = new URL(res.url);
    destination.pathname = web(destination.pathname);
    location.replace(destination.href);
    return new Promise(() => {});
  }
  const result = await res.json().catch(() => null);
  if (!res.ok || !result) {
    const e = result?.error;
    throw new RequestError(
      res.status,
      [
        e?.message || '内容服务暂时不可用',
        ...(Array.isArray(e?.fields) ? e.fields.map((f: { message: string }) => f.message) : []),
      ].join(' · '),
    );
  }
  return result;
}
export function useApi<T>(url: string | null) {
  const [state, set] = useState<{ url: string; value?: T; error?: RequestError }>();
  useEffect(() => {
    if (!url) return;
    const c = new AbortController();
    api<T>(url, undefined, 'GET', c.signal)
      .then((value) => {
        if (!c.signal.aborted) set({ value, url });
      })
      .catch((error) => {
        if (!c.signal.aborted) set({ url, error });
      });
    return () => c.abort();
  }, [url]);
  return state && state.url === url ? state : ({} as { value?: T; error?: RequestError });
}
export const labels: Record<string, string> = {
  studio: '内容工作台',
  archive: '成员档案',
  accounts: '账号管理',
  'auth/complete': '成员账号',
  posts: '最新动态',
  members: '成员介绍',
  seasons: '赛季档案',
  resources: '资料分享',
  search: '站内搜索',
  'rich-text': '富文本',
  page: '页面',
  post: '文章',
  season: '赛季',
  profile: '成员简介',
  resource: '资料',
  menu: '站点导航',
  site: '站点设置',
  category: '分类',
  action: '限时入口',
};
export const date = (s: string) =>
  new Date(s)
    .toLocaleDateString('zh-CN', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
    .replaceAll('/', '.');
