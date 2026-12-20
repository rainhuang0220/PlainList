import { createPinia, setActivePinia } from 'pinia';
import { expect, it, vi } from 'vitest';
import { useAuthStore } from '@/features/auth/model/useAuthStore';
import { useChatgptActivityStore } from './useChatgptActivityStore';

const api = vi.hoisted(() => ({ get: vi.fn(), del: vi.fn() }));
vi.mock('@/shared/api/useApi', () => ({ useApi: () => api }));
vi.mock('@/shared/auth/tokenStorage', () => ({
  clearToken: vi.fn(), setToken: vi.fn(), getToken: vi.fn(),
}));

it('drops cached journals and ignores late connection and journal data on account switch', async () => {
  setActivePinia(createPinia());
  const auth = useAuthStore();
  await auth.setAuth('a', 'reader', false, 1);
  const store = useChatgptActivityStore();
  const journal = { date: '2026-09-01', summaryMarkdown: 'private' };
  api.get.mockResolvedValueOnce([journal]).mockResolvedValueOnce({ status: 'connected' });
  await store.fetchRange(journal.date, journal.date);
  await store.fetchConnection();
  expect(store.journals[journal.date]).toEqual(journal);
  api.get.mockResolvedValueOnce([journal]).mockResolvedValueOnce({ status: 'connected' });
  const journals = store.fetchRange(journal.date, journal.date);
  const connection = store.fetchConnection();
  await auth.setAuth('b', 'new reader', false, 2);
  await Promise.allSettled([journals, connection]);
  expect(store.journals).toEqual({});
  expect(store.connection.status).toBe('not_connected');
});

it('evicts removed journals while preserving dates outside the refreshed range', async () => {
  setActivePinia(createPinia());
  const store = useChatgptActivityStore();
  api.get.mockResolvedValueOnce([{ date: '2026-09-01' }, { date: '2026-09-02' }]).mockResolvedValueOnce([]);
  await store.fetchRange('2026-09-01', '2026-09-02');
  await store.fetchRange('2026-09-02', '2026-09-02');
  expect(Object.keys(store.journals)).toEqual(['2026-09-01']);
});

it('excludes a single source date and rejects stale reads started before the exclusion', async () => {
  setActivePinia(createPinia());
  const store = useChatgptActivityStore();
  const date = '2026-09-01';
  const source = { date, id: 11, summaries: ['测试'] };
  api.get.mockResolvedValueOnce([source]);
  expect(await store.fetchSourceDays(date)).toEqual([source]);
  expect(api.get).toHaveBeenLastCalledWith('/chatgpt-activity/sources?date=' + date);
  let resolveLate!: (rows: unknown[]) => void;
  api.get.mockReturnValueOnce(new Promise(resolve => { resolveLate = resolve; }));
  const late = store.fetchRange(date, date);
  await store.excludeSourceDay(source);
  expect(api.del).toHaveBeenLastCalledWith('/chatgpt-activity/sources/11/days/' + date);
  resolveLate([{ date, summaryMarkdown: 'stale' }]);
  await late;
  expect(store.journals[date]).toBeUndefined();
});

it('does not replace a newer sync result with stale or failed status reads', async () => {
  setActivePinia(createPinia());
  const store = useChatgptActivityStore();
  let resolve!: (response: unknown) => void;
  api.get.mockReturnValueOnce(new Promise(r => { resolve = r; })).mockResolvedValueOnce({ syncState: 'complete' });
  const old = store.fetchConnection();
  await store.fetchConnection();
  resolve({ syncState: 'processing' });
  await old;
  expect(store.connection.syncState).toBe('complete');
  api.get.mockRejectedValueOnce(new Error('offline'));
  await expect(store.fetchConnection()).rejects.toThrow();
  expect(store.connectionError).toBe(true);
  expect(store.connection.syncState).toBe('complete');
});

it('evicts cached profile text before a delayed profile read can repopulate it', async () => {
  const { useUserProfileStore } = await import('@/features/user-profile/model/useUserProfileStore');
  setActivePinia(createPinia());
  const profile = useUserProfileStore();
  const store = useChatgptActivityStore();
  const stale = { traits: [{ id: 9, title: '自动', generatedSummary: 'XYZ', impactRatio: 0.2 }] };
  api.get.mockResolvedValueOnce(stale);
  await profile.fetch();
  expect(profile.drafts[9].userSummary).toBe('XYZ');
  profile.drafts[9].title = '手动草稿';
  let resolve!: (response: unknown) => void;
  api.get.mockReturnValueOnce(new Promise(r => { resolve = r; }));
  const late = profile.fetch();
  await store.excludeSourceDay({ id: 9, date: '2026-09-01', summaries: ['XYZ'] });
  resolve(stale);
  await late;
  expect(JSON.stringify([profile.traits, profile.drafts])).not.toContain('XYZ');
  expect(profile.drafts[9].title).toBe('手动草稿');
});
