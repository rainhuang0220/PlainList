import { expect, it, vi } from 'vitest';
import { finishReviews, reviewRecovery } from './reviewRecovery';
import { createDailyReviewSession } from './dailyReviewSession';

it('flushes before debounce and only restores unsynced dates to the verified owner', async () => {
  const persist = vi.fn().mockRejectedValue(new Error('offline'));
  const editor = createDailyReviewSession({ now: () => new Date(2026, 7, 28), persist, load: async () => ({content:'',version:0}) });
  await editor.loadCurrent();
  editor.noteInput('private');
  expect(await finishReviews(editor, 1)).toBe('retained');
  editor.dispose();
  expect(persist).toHaveBeenCalledExactlyOnceWith('2026-08-28', 'private', 0);
  expect(reviewRecovery(2)).toEqual([]);
  expect(reviewRecovery(null)).toBeNull();
  expect(reviewRecovery(1)).toMatchObject([{date:'2026-08-28',content:'private'}]);
});

it('bounds logout when a write hangs and keeps the pending text without a second submit', async () => {
  vi.useFakeTimers();
  try {
    const flushAll = vi.fn(() => new Promise<void>(() => {}));
    const leaving = finishReviews({ flushAll, unsaved: () => ({ today: 'pending' }) }, 3);
    await vi.advanceTimersByTimeAsync(3001);
    expect(await leaving).toBe('retained');
    expect(reviewRecovery(3)).toMatchObject([{date:'today',content:'pending'}]);
    expect(flushAll).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it('keeps distinct same-day recovery copies and deduplicates repeated logout', async () => {
  for (const content of ['第一稿', '第二稿', '第二稿', '']) {
    await finishReviews({flushAll: async () => {}, unsaved: () => ({'2026-08-28':content})}, 6);
  }
  expect(reviewRecovery(6)?.map(draft => draft.content)).toEqual(['', '第二稿', '第一稿']);
});
