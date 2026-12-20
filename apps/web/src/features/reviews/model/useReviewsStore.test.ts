import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  get: vi.fn(),
  put: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  del: vi.fn(),
}));

vi.mock('@/shared/api/useApi', () => ({
  useApi: () => api,
}));

import { useReviewsStore } from './useReviewsStore';

describe('useReviewsStore weekly summary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setActivePinia(createPinia());
  });

  it('loads today\'s saved snapshot through a read-only endpoint', async () => {
    api.get.mockResolvedValueOnce({
      status: 'ready',
      weekStart: '2026-08-24',
      weekEnd: '2026-08-30',
      promptVersion: 'weekly-summary-v1',
      cached: true,
      content: {
        overall: '稳定推进',
        summary: '日记记录了实验',
        comparison: '与上周接近',
        positive: '实验有证据',
        concerns: '无法判断娱乐是否挤压',
        nextFocus: ['继续论文实验'],
      },
    });

    const store = useReviewsStore();
    const result = await store.fetchWeeklySummary();
    expect(api.get).toHaveBeenCalledWith('/reviews/weekly-summary');
    expect(result.status).toBe('ready');
    expect(api.post).not.toHaveBeenCalled();
  });

  it('does not expose a page-triggered generation command', async () => {
    const store = useReviewsStore();
    expect((store as unknown as Record<string, unknown>).generateWeeklySummary).toBeUndefined();
    expect(api.post).not.toHaveBeenCalled();
  });
});

it('skips review requests for entirely future years and reversed ranges', async () => {
  vi.clearAllMocks();
  api.get.mockResolvedValue({});
  setActivePinia(createPinia());
  const store = useReviewsStore();
  await store.fetchYear(new Date().getFullYear() + 1);
  await store.fetchRange('2026-12-20', '2026-12-19');
  expect(api.get).not.toHaveBeenCalled();
});

describe('versioned diary bodies', () => {
  const day = '2026-08-28';
  const reply = (content: string, version = 1) => ({ entries: { [day]: { content, version } } });
  beforeEach(() => {
    vi.resetAllMocks();
    setActivePinia(createPinia());
  });
  it('keeps a confirmed copy separate from unsaved text and requires the original version', async () => {
    const store = useReviewsStore();
    api.get.mockResolvedValueOnce(reply('原文', 4));
    const base = await store.readDay(day);
    api.get.mockResolvedValueOnce(reply('电脑修改', 5));
    await store.ensureReview(day, 5);
    api.put.mockRejectedValueOnce(Object.assign(new Error('conflict'), {status:409}));
    await expect(store.persist(day, '手机修改', base.version)).rejects.toMatchObject({status:409});
    expect(api.put).toHaveBeenCalledWith('/reviews/' + day, {content:'手机修改',version:4});
    expect(store.getReview(day)).toBe('电脑修改');
    expect(store.savedReview).toBeNull();
  });
  it('refuses to treat old API replies or invalid versions as empty entries', async () => {
    const store = useReviewsStore();
    for (const invalid of [{}, { [day]:'legacy' }, reply('',0), reply('text',-1), { entries: [] }]) {
      api.get.mockResolvedValueOnce(invalid);
      await expect(store.readDay(day)).rejects.toThrow();
    }
    expect(store.versionOf(day)).toBeUndefined();
    expect(api.put).not.toHaveBeenCalled();
  });
  it('writes version zero only for a confirmed missing date and retains a cleared tombstone', async () => {
    const store = useReviewsStore();
    api.get.mockResolvedValueOnce({entries:{}});
    expect(await store.readDay(day)).toEqual({content:'',version:0});
    api.put.mockResolvedValueOnce({ok:true,version:1}).mockResolvedValueOnce({ok:true,version:2});
    await store.persist(day,'手记',0);
    expect(api.put).toHaveBeenCalledWith('/reviews/' + day, {content:'手记',version:0});
    await store.persist(day,'',1);
    expect(store.versionOf(day)).toBe(2);
    expect(store.savedReview).toEqual({dateKey:day, content:'',version:2});
    expect(store.getReview(day)).toBe('');
  });
  it('ignores delayed reads and acknowledgements from an earlier account', async () => {
    const store = useReviewsStore();
    api.get.mockResolvedValueOnce(reply('A'));
    const reading = store.fetchRange(day,day);
    api.put.mockResolvedValueOnce({ok:true,version:2});
    const writing = store.persist(day,'A2',1);
    store.clear();
    await reading;
    await expect(writing).rejects.toThrow();
    expect(store.getReview(day)).toBe('');
    expect(store.versionOf(day)).toBeUndefined();
    expect(store.savedReview).toBeNull();
  });
  it('rejects a stale preview body and never regresses on a late response', async () => {
    const store = useReviewsStore();
    api.post.mockResolvedValueOnce([{ dateKey:day, preview:'first', matches:true, version:3 }]);
    const [preview] = await store.fetchIndex(day,'2026-12-20','private');
    expect(api.post).toHaveBeenCalledWith('/reviews/index',{from:day,to:'2026-12-20',query:'private'},undefined);
    expect(store.getReview(day)).toBe('');
    api.get.mockResolvedValueOnce(reply('old',2));
    await expect(store.ensureReview(day,preview.version)).rejects.toThrow();
    api.get.mockResolvedValueOnce(reply('first\nprivate',3));
    await store.ensureReview(day,3);
    const reads = api.get.mock.calls.length;
    await store.ensureReview(day,3);
    expect(api.get.mock.calls.length).toBe(reads);
    api.get.mockResolvedValueOnce(reply('old',2));
    await store.fetchRange(day,day);
    expect(store.getReview(day)).toBe('first\nprivate');
    expect(store.versionOf(day)).toBe(3);
  });
  it('does not label an unacknowledged recovery saved or change the text used for comparison', async () => {
    const store = useReviewsStore();
    api.get.mockResolvedValueOnce(reply('changed elsewhere'));
    await store.fetchRange(day,day);
    api.put.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ok:true}).mockResolvedValueOnce({ok:true,version:2});
    await expect(store.restore(day,'private',1)).rejects.toThrow('offline');
    await expect(store.restore(day,'private',1)).rejects.toThrow();
    expect(store.getReview(day)).toBe('changed elsewhere');
    await store.restore(day,'private',1);
    expect(store.getReview(day)).toBe('private');
  });
});
