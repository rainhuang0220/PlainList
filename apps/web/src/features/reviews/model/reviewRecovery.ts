import { reactive } from 'vue';

// One renderer has a fixed API origin. Retain failed drafts only for the
// lifetime of that renderer, never in plaintext persistent browser storage.
type Draft = { id: number; date: string; content: string };
const accounts = new Map<number, Draft[]>();
let nextDraft = 0;

export function retainDraft(drafts: Draft[], date: string, content: string) {
  if (drafts.some(draft => draft.date === date && draft.content === content)) return;
  drafts.unshift({ id: ++nextDraft, date, content });
}

export function reviewRecovery(userId: number | null) {
  if (!userId) return null;
  let drafts = accounts.get(userId);
  if (!drafts) {
    drafts = reactive<Draft[]>([]);
    accounts.set(userId, drafts);
  }
  return drafts;
}

type Editor = {
  flushAll(): Promise<void>;
  unsaved(): Record<string, string>;
};

export async function finishReviews(editor: Editor, userId: number | null) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      editor.flushAll(),
      new Promise<void>(resolve => { timer = setTimeout(resolve, 3000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  const remaining = editor.unsaved();
  if (!Object.keys(remaining).length) return 'saved';
  const drafts = reviewRecovery(userId);
  if (!drafts) return 'unidentified';
  for (const [date, content] of Object.entries(remaining)) retainDraft(drafts, date, content);
  return 'retained';
}
