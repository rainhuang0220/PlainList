import { describe, expect, it, vi } from 'vitest';
import { createDailyReviewSession } from './dailyReviewSession';

const day = '2026-12-20';
const now = () => new Date(2026, 11, 20, 11);
const original = { content: '原文', version: 4 };
function delayedRead() {
  let resolve!: (value: typeof original) => void;
  const promise = new Promise<typeof original>(done => { resolve = done; });
  return { resolve, promise };
}
describe('diary write protection', () => {
  it('keeps early input as a draft through background flush and shows both texts after hydration', async () => {
    const gate = delayedRead();
    const persist = vi.fn().mockResolvedValue({ content: '草稿', version: 5 });
    const editor = createDailyReviewSession({ now, persist, load: () => gate.promise });
    const reading = editor.loadCurrent();
    editor.noteInput('草稿');
    await editor.flushAll();
    expect(persist).not.toHaveBeenCalled();
    expect(editor.unsaved()).toEqual({ [day]: '草稿' });
    gate.resolve(original);
    await reading;
    expect(editor.getText()).toBe('草稿');
    expect(editor.conflicts()).toEqual({ [day]: original });
    await editor.flushAll();
    expect(persist).not.toHaveBeenCalled();
    await editor.resolveConflict(day, 'local', original.version);
    expect(persist).toHaveBeenCalledExactlyOnceWith(day, '草稿', 4);
    expect(editor.unsaved()).toEqual({});
  });
});

it('a read failure during composition cannot strand the next editor in IME mode', async () => {
  const load = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(original);
  const persist = vi.fn().mockResolvedValue({ content: '重试后新输入', version: 5 });
  const editor = createDailyReviewSession({ now, persist, load });
  const read = editor.loadCurrent();
  editor.startComposition();
  await read;
  expect(editor.isComposing()).toBe(false);
  await editor.loadCurrent();
  expect(editor.getLoadStatus()).toBe('ready');
  expect(editor.getText()).toBe(original.content);
  expect(persist).not.toHaveBeenCalled();
  editor.noteInput('重试后新输入');
  await editor.flush();
  expect(persist).toHaveBeenCalledExactlyOnceWith(day, '重试后新输入', 4);
});

it('keeps retry visible while offline after a conflict, and never retries the stale write', async () => {
  const load = vi.fn().mockResolvedValueOnce(original).mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({content: '电脑',version: 5});
  const persist = vi.fn().mockRejectedValue(Object.assign(new Error('conflict'), {status:409}));
  const editor = createDailyReviewSession({ now, persist, load });
  await editor.loadCurrent();
  editor.noteInput('手机');
  await editor.flush();
  editor.noteInput('手机改稿');
  expect(editor.getStatus()).toBe('error');
  await editor.retry(day);
  expect(editor.getText()).toBe('手机改稿');
  expect(editor.conflicts()[day]).toEqual({content:'电脑',version:5});
  expect(persist).toHaveBeenCalledTimes(1);
  await editor.resolveConflict(day, 'server', 5);
  expect(editor.getText()).toBe('电脑');
  expect(editor.unsaved()).toEqual({});
});

it('does not automatically undo a deliberate clear that predates the first read', async () => {
  const persist = vi.fn();
  const editor = createDailyReviewSession({ now, persist, load: async () => ({content:'',version:6}) });
  const reading = editor.loadCurrent();
  editor.noteInput('旧草稿');
  await reading;
  expect(editor.conflicts()[day]).toEqual({content:'',version:6});
  await editor.flushAll();
  expect(persist).not.toHaveBeenCalled();
});

it('keeps the exact edit base when a remote read wins a race against the save timer', async () => {
  const persist = vi.fn().mockResolvedValue({content:'手机',version:5});
  const editor = createDailyReviewSession({ now, persist, load: async () => original });
  await editor.loadCurrent();
  editor.noteInput('手机');
  editor.acceptConfirmed(day, {content:'远端', version:6});
  expect(editor.getText()).toBe('手机');
  await editor.flush();
  expect(persist).toHaveBeenCalledWith(day,'手机',4);
  editor.acceptConfirmed(day, {content:'远端',version:6});
  expect(editor.getText()).toBe('远端');
});

it('serializes the next local edit against its own preceding acknowledgement', async () => {
  const gate = delayedRead();
  const persist = vi.fn().mockReturnValueOnce(gate.promise).mockResolvedValueOnce({content:'甲乙', version:6});
  const editor = createDailyReviewSession({ now, persist, load: async () => original });
  await editor.loadCurrent();
  editor.noteInput('甲');
  const first = editor.flush();
  editor.noteInput('甲乙');
  gate.resolve({content:'甲',version:5});
  await first;
  expect(persist.mock.calls).toEqual([[day,'甲',4],[day,'甲乙',5]]);
  expect(editor.getText()).toBe('甲乙');
  editor.dispose();
});

it('unlocks ordinary input when a composition was cancelled during the initial read', async () => {
  const persist = vi.fn().mockResolvedValue({ content: '原文补记', version: 5 });
  const editor = createDailyReviewSession({ now, persist, load: async () => original });
  const read = editor.loadCurrent();
  editor.startComposition();
  await read;
  editor.endComposition('');
  expect(editor.getText()).toBe('原文');
  editor.noteInput('原文补记');
  await editor.flush();
  expect(persist).toHaveBeenCalledExactlyOnceWith(day, '原文补记', 4);
});
