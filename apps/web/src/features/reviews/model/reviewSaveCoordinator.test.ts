import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDailyReviewSession } from './dailyReviewSession';
import { createReviewSaveCoordinator, REVIEW_AUTOSAVE_MS } from './reviewSaveCoordinator';

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('reviewSaveCoordinator', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('saves after debounce with the date passed at schedule time', async () => {
    const persist = vi.fn().mockResolvedValue(undefined);
    const save = createReviewSaveCoordinator({ persist, debounceMs: REVIEW_AUTOSAVE_MS });

    save.schedule('2026-08-28', '今天完成了论文实验。');
    expect(persist).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(REVIEW_AUTOSAVE_MS);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenCalledWith('2026-08-28', '今天完成了论文实验。');
    expect(save.status('2026-08-28')).toBe('saved');
    save.dispose();
  });

  it('coalesces rapid edits so the last body is what persists', async () => {
    const persist = vi.fn().mockResolvedValue(undefined);
    const save = createReviewSaveCoordinator({ persist, debounceMs: REVIEW_AUTOSAVE_MS });

    save.schedule('2026-08-28', 'A');
    await vi.advanceTimersByTimeAsync(100);
    save.schedule('2026-08-28', 'AB');
    await vi.advanceTimersByTimeAsync(100);
    save.schedule('2026-08-28', 'ABC');
    await vi.advanceTimersByTimeAsync(100);
    save.schedule('2026-08-28', 'ABCD');
    expect(persist).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(REVIEW_AUTOSAVE_MS);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenCalledWith('2026-08-28', 'ABCD');
    save.dispose();
  });

  it('serializes overlapping persists so an older in-flight body cannot win', async () => {
    const first = deferred();
    const second = deferred();
    const persist = vi.fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const save = createReviewSaveCoordinator({ persist, debounceMs: REVIEW_AUTOSAVE_MS });

    save.schedule('2026-08-28', 'ABC');
    await vi.advanceTimersByTimeAsync(REVIEW_AUTOSAVE_MS);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenCalledWith('2026-08-28', 'ABC');

    save.schedule('2026-08-28', 'ABCD');
    first.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(persist).toHaveBeenCalledTimes(2);
    expect(persist.mock.calls[1]).toEqual(['2026-08-28', 'ABCD']);

    second.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(save.status('2026-08-28')).toBe('saved');
    save.dispose();
  });

  it('binds persist to the scheduled date even when the calendar day has moved', async () => {
    const persist = vi.fn().mockResolvedValue(undefined);
    const save = createReviewSaveCoordinator({ persist, debounceMs: REVIEW_AUTOSAVE_MS });

    save.schedule('2026-08-28', '完成论文实验');
    await vi.advanceTimersByTimeAsync(REVIEW_AUTOSAVE_MS);
    expect(persist).toHaveBeenCalledWith('2026-08-28', '完成论文实验');
    save.dispose();
  });

  it('does not persist when never edited', async () => {
    const persist = vi.fn().mockResolvedValue(undefined);
    const save = createReviewSaveCoordinator({ persist, debounceMs: REVIEW_AUTOSAVE_MS });
    await save.flush('2026-08-29');
    expect(persist).not.toHaveBeenCalled();
    save.dispose();
  });

  it('keeps dirty content when persist fails', async () => {
    const persist = vi.fn().mockRejectedValue(new Error('network'));
    const save = createReviewSaveCoordinator({ persist, debounceMs: REVIEW_AUTOSAVE_MS });

    save.schedule('2026-08-28', '未落盘');
    await vi.advanceTimersByTimeAsync(REVIEW_AUTOSAVE_MS);
    expect(save.status('2026-08-28')).toBe('error');
    expect(save.isDirty('2026-08-28')).toBe(true);

    persist.mockResolvedValueOnce(undefined);
    const ok = await save.flush('2026-08-28');
    expect(ok).toBe(true);
    expect(persist).toHaveBeenLastCalledWith('2026-08-28', '未落盘');
    expect(save.status('2026-08-28')).toBe('saved');
    save.dispose();
  });
});

describe('dailyReviewSession', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('rollover flushes yesterday then loads a blank today', async () => {
    let now = new Date(2026, 7, 28, 23, 55, 0);
    const written: Array<{ date: string; content: string }> = [];
    const persist = vi.fn(async (date: string, content: string) => {
      written.push({ date, content });
      return { content, version: 1 };
    });
    const load = vi.fn(async (_date: string) => ({content: '', version: 0}));

    const session = createDailyReviewSession({
      now: () => now,
      persist,
      load,
      debounceMs: REVIEW_AUTOSAVE_MS,
    });
    session.attach('2026-08-28', {content:'今天',version:1});
    session.noteInput('今天完成了论文实验。');
    await vi.advanceTimersByTimeAsync(REVIEW_AUTOSAVE_MS);
    expect(written).toEqual([{ date: '2026-08-28', content: '今天完成了论文实验。' }]);

    now = new Date(2026, 7, 29, 0, 2, 0);
    await session.applyNow();

    expect(session.getEditingDate()).toBe('2026-08-29');
    expect(session.getText()).toBe('');
    expect(load).toHaveBeenCalledWith('2026-08-29');
    expect(written).toEqual([{ date: '2026-08-28', content: '今天完成了论文实验。' }]);

    session.noteInput('今天开始做实验分析。');
    await vi.advanceTimersByTimeAsync(REVIEW_AUTOSAVE_MS);
    expect(written).toEqual([
      { date: '2026-08-28', content: '今天完成了论文实验。' },
      { date: '2026-08-29', content: '今天开始做实验分析。' },
    ]);
    session.dispose();
  });

  it('keeps an in-flight save on 8/28 while switching the editor to 8/29', async () => {
    let now = new Date(2026, 7, 28, 23, 59, 0);
    const first = deferred<{content: string; version: number}>();
    const persist = vi.fn()
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValue(undefined);
    const load = vi.fn(async () => ({content:'', version:0}));

    const session = createDailyReviewSession({
      now: () => now,
      persist,
      load,
      debounceMs: REVIEW_AUTOSAVE_MS,
    });
    session.attach('2026-08-28', {content:'',version:0});
    session.noteInput('A');
    await vi.advanceTimersByTimeAsync(REVIEW_AUTOSAVE_MS);
    expect(persist).toHaveBeenCalledWith('2026-08-28', 'A', 0);

    now = new Date(2026, 7, 29, 0, 0, 1);
    const switched = session.applyNow();
    first.resolve({content:'A',version:1});
    await switched;

    expect(persist.mock.calls[0]).toEqual(['2026-08-28', 'A', 0]);
    expect(session.getEditingDate()).toBe('2026-08-29');
    expect(session.getText()).toBe('');
    session.dispose();
  });

  it('resume after the calendar day changes switches the editor', async () => {
    let now = new Date(2026, 7, 28, 22, 0, 0);
    const persist = vi.fn().mockResolvedValue(undefined);
    const load = vi.fn(async () => ({content:'', version:0}));
    const session = createDailyReviewSession({
      now: () => now,
      persist,
      load,
      debounceMs: REVIEW_AUTOSAVE_MS,
    });
    session.attach('2026-08-28', {content:'昨晚',version:1});

    now = new Date(2026, 7, 29, 8, 0, 0);
    await session.applyNow();
    expect(session.getEditingDate()).toBe('2026-08-29');
    expect(session.getText()).toBe('');
    expect(load).toHaveBeenCalledWith('2026-08-29');
    session.dispose();
  });

  it('save primitive does not consult today() for a historical dateKey', async () => {
    const persist = vi.fn().mockResolvedValue(undefined);
    const save = createReviewSaveCoordinator({ persist, debounceMs: 0 });
    save.schedule('2026-08-20', 'should not happen from UI');
    await vi.advanceTimersByTimeAsync(0);
    expect(persist).toHaveBeenCalledWith('2026-08-20', 'should not happen from UI');
    save.dispose();
  });
});

describe('session shutdown', () => {
  it('retains the latest unacknowledged text for every affected date, including explicit erasure', async () => {
    const first = deferred<{content: string; version: number}>();
    const persist = vi.fn().mockReturnValueOnce(first.promise).mockRejectedValue(new Error('offline'));
    let today = new Date(2026, 7, 28);
    const session = createDailyReviewSession({
      now: () => today, persist, load: async () => ({content:'', version:0}),
    });
    await session.loadCurrent();
    session.noteInput('old');
    const writing = session.flush();
    session.noteInput('new');
    expect(session.unsaved()).toEqual({ '2026-08-28': 'new' });
    first.resolve({content:'A',version:1});
    await writing;
    today = new Date(2026, 7, 29);
    session.attach('2026-08-29', {content:'remove me',version:1});
    session.noteInput('');
    await session.flushAll();
    expect(session.unsaved()).toEqual({ '2026-08-28': 'new', '2026-08-29': '' });
    session.dispose();
  });

  it('captures an in-flight write even when the editor has no queued timer', async () => {
    const gate = deferred();
    const save = createReviewSaveCoordinator({ persist: () => gate.promise });
    save.schedule('2026-08-28', 'editing');
    const flush = save.flushAll();
    expect(save.unsaved()).toEqual({ '2026-08-28': 'editing' });
    gate.resolve();
    await flush;
    expect(save.unsaved()).toEqual({});
  });
});

describe('diary hydration and rollover failures', () => {
  it('never considers an early edit saved before the initial read is resolved', async () => {
    const first = deferred<{content: string; version: number}>();
    const persist = vi.fn();
    const editor = createDailyReviewSession({
      now: () => new Date(2026, 7, 28), persist, load: () => first.promise,
    });
    const reading = editor.loadCurrent();
    editor.noteInput('modified');
    expect(await editor.flush()).toBe(false);
    first.resolve({content:'old', version:1});
    await reading;
    expect(editor.getText()).toBe('modified');
    expect(persist).not.toHaveBeenCalled();
    expect(editor.getStatus()).not.toBe('saved');
    editor.dispose();
  });
  it('does not show a failed read as an empty day and allows retry', async () => {
    let now = new Date(2026, 7, 28);
    const load = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({content:'server',version:1});
    const editor = createDailyReviewSession({ now: () => now, persist: vi.fn(), load });
    editor.attach('2026-08-28',{content:'yesterday', version:1});
    now = new Date(2026, 7, 29);
    await editor.applyNow();
    expect(editor.getCurrentDate()).toBe('2026-08-29');
    expect(editor.getLoadStatus()).toBe('error');
    expect(editor.getEditingDate()).toBe('2026-08-28');
    expect(editor.getText()).toBe('yesterday');
    await editor.loadCurrent();
    expect(editor.getLoadStatus()).toBe('ready');
    expect(editor.getText()).toBe('server');
    editor.dispose();
  });
  it('exposes yesterday’s failed save for retry without losing the next day’s content', async () => {
    let now = new Date(2026, 7, 28);
    const persist = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
    const editor = createDailyReviewSession({ now: () => now, persist, load: async () => ({content:'server',version:1}) });
    await editor.loadCurrent();
    editor.noteInput('unsaved');
    now = new Date(2026, 7, 29);
    await editor.applyNow();
    expect(editor.getText()).toBe('server');
    expect(editor.failedDrafts()).toEqual({ '2026-08-28': 'unsaved' });
    await editor.retry('2026-08-28');
    expect(editor.failedDrafts()).toEqual({});
    expect(persist).toHaveBeenLastCalledWith('2026-08-28', 'unsaved', 1);
    expect(editor.getText()).toBe('server');
    editor.dispose();
  });
});
