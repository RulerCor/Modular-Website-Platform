export const richMarks = ['bold', 'italic', 'underline', 'strike', 'code'] as const;
export type RichMark = (typeof richMarks)[number];
export const richCollections = ['home', 'posts', 'seasons', 'members', 'resources'] as const;
export type RichTarget =
  | { type: 'external'; url: string }
  | { type: 'internal' | 'action'; id: string }
  | { type: 'collection'; name: (typeof richCollections)[number] };
export type RichRun<A> = { type: 'break' } | ({ type: 'text'; text: string; marks?: RichMark[] } & A);
export type RichText<A> = (
  | { type: 'paragraph' | 'quote'; children: RichRun<A>[] }
  | { type: 'heading'; level: 2 | 3 | 4; children: RichRun<A>[] }
  | { type: 'list'; ordered: boolean; start?: number; items: RichRun<A>[][] }
)[];
export type DraftRichText = RichText<{ target?: RichTarget }>;
export type DraftRun = RichRun<{ target?: RichTarget }>;
export type ProjectedRichText = RichText<{ href?: string }>;

export function richText<A>(content: RichText<A>) {
  return content
    .flatMap((node) => (node.type === 'list' ? node.items : [node.children]))
    .map((line) => line.map((run) => (run.type === 'text' ? run.text : '\n')).join(''))
    .join('\n');
}

export function externalRichTarget(value: string): RichTarget | undefined {
  const input = value.trim();
  if (!/^https:\/\//i.test(input) || input.length > 2048) return;
  try {
    const url = new URL(input);
    if (url.protocol === 'https:' && !url.username && !url.password) return { type: 'external', url: input };
  } catch {
    // Keep link text even when the pasted URL is invalid.
  }
}
