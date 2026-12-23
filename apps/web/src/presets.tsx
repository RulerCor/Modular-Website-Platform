import { web, type Account, type Site } from './api';
import type { Draft } from './fields';
import './presets.css';

type BlockSeed = Omit<NonNullable<Draft['blocks']>[number], 'id'>;
const hero = (heading: string, body: string): BlockSeed => ({ type: 'hero', heading, body });
const text = (heading: string, body: string): BlockSeed => ({ type: 'text', heading, body });
const posts = (heading: string): BlockSeed => ({ type: 'posts', heading, mode: 'all', limit: 6 });

function pageDraft(slot: 'custom' | 'home', title: string, summary: string, ...blocks: BlockSeed[]): Draft {
  return {
    kind: 'page',
    slot,
    title,
    summary,
    blocks: blocks.map((block) => ({
      ...block,
      // getRandomValues is also available when studio is served over HTTP.
      id: Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join(
        '',
      ),
    })),
  };
}

function resources(site: Site): BlockSeed {
  return site.features.resources
    ? { type: 'resources', heading: '可用资料', limit: 6 }
    : text('资料目录', '在这里列出推荐资料，并为每项补充用途、来源与可访问的链接。');
}

type PageTemplate = {
  title: string;
  description: string;
  draft: (site: Site) => Draft;
};
const pageTemplates = {
  updates: {
    title: '动态与文章',
    description: '主视觉、栏目导语和自动更新的文章列表。适合日志、动态或文章索引。',
    draft: () =>
      pageDraft(
        'custom',
        '动态与文章',
        '浏览本站近期发布的文章与动态。',
        hero('动态与文章', '这里汇集近期记录、项目进展与新发布的文章。'),
        text('栏目导读', '在这里介绍栏目的主题，或说明读者可以从哪些文章开始。'),
        posts('最新文章'),
      ),
  },
  about: {
    title: '关于与参与',
    description: '主视觉加两段图文，说明团队使命、正在做的事，以及怎样参与。',
    draft: () =>
      pageDraft(
        'custom',
        '关于与参与',
        '了解我们的工作，以及如何加入或合作。',
        hero('关于我们', '用一句话介绍团队服务的人群和想解决的问题。'),
        text('我们在做什么', '介绍团队目前的项目、开展方式和取得的进展。'),
        text('怎样参与', '说明参与条件、报名步骤与联系渠道。'),
      ),
  },
  'resource-guide': {
    title: '资料导览',
    description: '资料说明、使用提示和目录。启用资料模块时，目录显示已公开的资料。',
    draft: (site: Site) =>
      pageDraft(
        'custom',
        '资料导览',
        '查找资料，并了解适用场景、引用方式和使用条件。',
        hero('资料导览', '先从下方目录选择适合你的资料。'),
        resources(site),
        text('引用与反馈', '说明如何标注来源、在哪里查看许可，以及如何反馈错误。'),
      ),
  },
} satisfies Record<string, PageTemplate>;

type SitePreset = {
  title: string;
  description: string;
  summary: string;
  home: (site: Site) => Draft;
  companion: PageTemplate;
};
const sitePresets = {
  journal: {
    title: '观察日志',
    description: '给个人刊物、观察项目或编辑部：让读者从最新文章开始。',
    summary: '记录长期关注的主题，整理观察、访谈与阅读笔记。',
    home: () =>
      pageDraft(
        'home',
        '观察日志',
        '从近期文章开始，了解我们正在关注什么。',
        hero('观察日志', '把值得长期追踪的事，写成一篇篇可以回看的记录。'),
        posts('最新记录'),
        text('我们关注什么', '列出想长期跟踪的主题，并补充选题与更新方式。'),
      ),
    companion: {
      title: '关于这份日志',
      description: '给新读者介绍选题、更新节奏，以及怎样提供线索。',
      draft: () =>
        pageDraft(
          'custom',
          '关于这份日志',
          '了解日志的选题和写作方式。',
          text('这份日志从何而来', '写下记录的起因、关注的范围，以及希望与哪些读者交流。'),
          text('提供线索', '告诉读者可以怎样分享线索或指出记录中的错误。'),
        ),
    },
  },
  organization: {
    title: '组织官网',
    description: '给社团、社区或机构：介绍团队工作，并说明参与和合作方式。',
    summary: '了解我们的项目、近期进展和参与方式。',
    home: () =>
      pageDraft(
        'home',
        '组织官网',
        '从这里认识团队，了解正在进行的项目。',
        hero('认识我们的团队', '用一句话说清楚你们为谁做什么。'),
        text('正在开展的项目', '列出当前项目，说明各自的目标和进展。'),
        text('参与与合作', '介绍开放的参与方式，以及团队能与伙伴一起开展什么。'),
        posts('近期动态'),
      ),
    companion: pageTemplates.about,
  },
  resources: {
    title: '开放资料室',
    description: '给工作室、项目组或社区：整理可查找、可引用的资料。',
    summary: '收录项目资料、方法与参考文档，方便查阅和引用。',
    home: (site: Site) =>
      pageDraft(
        'home',
        '开放资料室',
        '从资料目录开始查找项目文档与实用参考。',
        hero('开放资料室', '在这里查找资料，并了解它们适合用在什么场景。'),
        resources(site),
        text('收录范围', '写明资料目录面向谁、包含什么，以及怎样提出补充建议。'),
      ),
    companion: pageTemplates['resource-guide'],
  },
} satisfies Record<string, SitePreset>;

type PresetId = keyof typeof sitePresets;
type TemplateId = keyof typeof pageTemplates;
const siteLibrary = '/studio?starter=site';
const pageLibrary = '/studio?starter=page';

function isPreset(id: string): id is PresetId {
  return Object.hasOwn(sitePresets, id);
}
function isTemplate(id: string): id is TemplateId {
  return Object.hasOwn(pageTemplates, id);
}

export function canUsePageTemplates(user: Account) {
  return user.roles.includes('editor') || user.roles.includes('publisher');
}
export function canUseSitePresets(site: Site, user: Account) {
  return !site.site && user.roles.includes('publisher');
}

export type DraftStarter = {
  label: string;
  back: string;
  backLabel: string;
  draft: () => Draft;
};

// Undefined means a regular blank editor; null means an invalid or unavailable prefill link.
export function draftStarter(
  params: URLSearchParams,
  kind: string,
  site: Site,
  user: Account,
): DraftStarter | undefined | null {
  const template = params.get('template');
  const preset = params.get('preset');
  const part = params.get('part');
  if (template !== null) {
    if (
      preset !== null ||
      part !== null ||
      kind !== 'page' ||
      !canUsePageTemplates(user) ||
      !isTemplate(template)
    )
      return null;
    const spec: PageTemplate = pageTemplates[template];
    return { label: spec.title, back: pageLibrary, backLabel: '返回页面模板', draft: () => spec.draft(site) };
  }
  if (preset === null) return part === null ? undefined : null;
  if (!canUseSitePresets(site, user) || !isPreset(preset)) return null;

  const spec: SitePreset = sitePresets[preset];
  const detail = { label: spec.title, back: siteLibrary + '&preset=' + preset, backLabel: '返回站点预设' };
  if (part === 'settings' && kind === 'site')
    return { ...detail, draft: () => ({ kind: 'site', title: spec.title, summary: spec.summary }) };
  if (part === 'home' && kind === 'page') return { ...detail, draft: () => spec.home(site) };
  if (part === 'companion' && kind === 'page') return { ...detail, draft: () => spec.companion.draft(site) };
  return null;
}

export function StarterLinks({ site, user }: { site: Site; user: Account }) {
  return (
    <>
      {canUseSitePresets(site, user) && (
        <a className="btn outline" href={web(siteLibrary)}>
          站点预设
        </a>
      )}
      {canUsePageTemplates(user) && (
        <a className="btn outline" href={web(pageLibrary)}>
          页面模板
        </a>
      )}
    </>
  );
}

export function StarterLibrary({
  view,
  preset,
  site,
  user,
}: {
  view: string;
  preset: string | null;
  site: Site;
  user: Account;
}) {
  if (view === 'page' && canUsePageTemplates(user))
    return (
      <section className="starter" aria-labelledby="starter-title">
        <h1 id="starter-title">页面模板</h1>
        <p>为当前站点新建自定义页面。标题、正文和区块都可以编辑；模板不会改动已有页面。</p>
        <ul className="starter-grid">
          {Object.entries(pageTemplates).map(([id, spec]) => (
            <li key={id}>
              <h2>{spec.title}</h2>
              <p>{spec.description}</p>
              <a className="btn outline" href={web('/studio?new=page&template=' + id)}>
                使用「{spec.title}」模板
              </a>
            </li>
          ))}
        </ul>
      </section>
    );

  if (view === 'site' && canUseSitePresets(site, user)) {
    if (preset === null)
      return (
        <section className="starter" aria-labelledby="starter-title">
          <h1 id="starter-title">站点预设</h1>
          <p>先选一个建站方向，再分别预填站点设置、首页和一张配套页面。只保存你需要的草稿。</p>
          <ul className="starter-grid">
            {Object.entries(sitePresets).map(([id, spec]) => (
              <li key={id}>
                <h2>{spec.title}</h2>
                <p>{spec.description}</p>
                <a className="btn outline" href={web(siteLibrary + '&preset=' + id)}>
                  查看「{spec.title}」预设
                </a>
              </li>
            ))}
          </ul>
        </section>
      );

    if (isPreset(preset)) {
      const spec: SitePreset = sitePresets[preset];
      const steps = [
        {
          part: 'settings',
          kind: 'site',
          title: '站点设置',
          description: '预填站名与简介，补上实际的公共邮箱。',
        },
        { part: 'home', kind: 'page', title: '首页', description: '按这个建站方向预填首页区块。' },
        {
          part: 'companion',
          kind: 'page',
          title: spec.companion.title,
          description: spec.companion.description,
        },
      ];
      return (
        <section className="starter" aria-labelledby="starter-title">
          <a href={web(siteLibrary)}>返回全部预设</a>
          <h1 id="starter-title">{spec.title} · 站点预设</h1>
          <p>{spec.description}</p>
          <ol className="starter-grid">
            {steps.map(({ part, kind, title, description }, i) => (
              <li key={part}>
                <span className="starter-index" aria-hidden="true">
                  0{i + 1}
                </span>
                <h2>{title}</h2>
                <p>{description}</p>
                <a className="btn outline" href={web(`/studio?new=${kind}&preset=${preset}&part=${part}`)}>
                  预填{title}
                </a>
              </li>
            ))}
          </ol>
          <p>
            每项都需在编辑器中单独保存，不会自动发布或改动导航。已有站点设置或首页稿件时，请回工作台继续编辑。
          </p>
        </section>
      );
    }
  }

  return (
    <p role="alert">
      当前站点或账号无法使用此预设或模板。<a href={web('/studio')}>返回内容工作台</a>
    </p>
  );
}
