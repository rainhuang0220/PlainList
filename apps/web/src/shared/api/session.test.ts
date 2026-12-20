import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAuthStore } from '@/features/auth/model/useAuthStore';
import { useApi } from './useApi';

vi.mock('@/shared/auth/tokenStorage', () => ({ setToken: vi.fn(), clearToken: vi.fn() }));

beforeEach(() => {
  vi.stubGlobal('window', { location: { protocol: 'https:' }, setTimeout, clearTimeout });
  setActivePinia(createPinia());
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('rejects late responses and an old editor can never submit with a new account', async () => {
  const auth = useAuthStore();
  await auth.setAuth('alice', 'Alice', false, 1);
  const api = useApi();
  let finish!: (res: Response) => void;
  const fetchMock = vi.fn(() => new Promise<Response>(r => { finish = r; }));
  vi.stubGlobal('fetch', fetchMock);
  const read = api.get('/reviews');
  await auth.logout();
  setActivePinia(createPinia());
  await useAuthStore().setAuth('bob', 'Bob', false, 2);
  finish(Response.json({ secret: 'alice' }));
  await expect(read).rejects.toMatchObject({ name: 'AbortError' });
  await expect(api.put('/reviews/2026-08-29', { content: 'alice' })).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('cancels the matching IPC request on logout even if the bridge never settles', async () => {
  const request = vi.fn((_args: {requestId: string}) => new Promise(() => {}));
  const cancel = vi.fn(async () => {});
  vi.stubGlobal('window', { location: { protocol: 'file:' }, setTimeout, clearTimeout, plainlistDesktop: { api: { request, cancel } } });
  const auth = useAuthStore();
  await auth.setAuth('alice', 'Alice', false, 1);
  const read = useApi().get('/reviews');
  await auth.logout();
  expect(cancel).toHaveBeenCalledWith(request.mock.calls[0][0].requestId);
  await expect(read).rejects.toMatchObject({ name: 'AbortError' });
});

it('enforces IPC timeouts, pre-aborted calls, and empty responses', async () => {
  vi.useFakeTimers();
  const request = vi.fn().mockResolvedValueOnce({ status: 204, body: '' }).mockImplementation(() => new Promise(() => {}));
  const cancel = vi.fn(async () => {});
  vi.stubGlobal('window', { location: { protocol: 'file:' }, setTimeout, clearTimeout, plainlistDesktop: { api: { request, cancel } } });
  await useAuthStore().setAuth('alice', 'Alice', false, 1);
  const api = useApi();
  await expect(api.del('/old', AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
  await expect(api.del('/old')).resolves.toBeUndefined();
  const expired = expect(api.get('/reviews')).rejects.toThrow('超时');
  await vi.advanceTimersByTimeAsync(20001);
  await expired;
  expect(request).toHaveBeenCalledTimes(2);
  expect(cancel).toHaveBeenCalledWith(request.mock.calls[1][0].requestId);
});

it.each([401, 429, 503])('preserves HTTP %i and expires only a rejected authenticated session', async status => {
  const auth = useAuthStore();
  await auth.setAuth('alice', 'Alice', false, 1);
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'retry' }, { status })));
  await expect(useApi().get('/plans')).rejects.toMatchObject({ status });
  expect(auth.expired).toBe(status === 401);
});

it('counts delayed response bodies against the original deadline without expiring the identity', async () => {
  vi.useFakeTimers();
  await useAuthStore().setAuth('alice', 'Alice', false, 1);
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: () => new Promise(() => {}) })));
  const result = expect(useApi().get('/plans')).rejects.toMatchObject({ kind: 'timeout' });
  await vi.advanceTimersByTimeAsync(20001);
  await result;
  expect(useAuthStore().expired).toBe(false);
});
