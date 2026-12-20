import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const memory = new Map<string, string>();

vi.mock('@/shared/auth/tokenStorage', () => ({
  TOKEN_KEY: 'pl_token',
  getToken: vi.fn(async () => memory.get('pl_token') ?? null),
  setToken: vi.fn(async (token: string) => {
    memory.set('pl_token', token);
  }),
  clearToken: vi.fn(async () => {
    memory.delete('pl_token');
  }),
}));

import { clearToken, getToken, setToken } from '@/shared/auth/tokenStorage';
import { useAuthStore } from './useAuthStore';

describe('useAuthStore', () => {
  beforeEach(() => {
    memory.clear();
    vi.clearAllMocks();
    setActivePinia(createPinia());
  });

  it('persists login state and clears it on logout', async () => {
    const auth = useAuthStore();
    await auth.setAuth('token-123', 'alice', true);

    expect(auth.token).toBe('token-123');
    expect(auth.currentUser).toBe('alice');
    expect(auth.isAdmin).toBe(true);
    expect(auth.isLoggedIn).toBe(true);
    expect(setToken).toHaveBeenCalledWith('token-123');

    await auth.logout();

    expect(auth.token).toBeNull();
    expect(auth.currentUser).toBeNull();
    expect(auth.isAdmin).toBe(false);
    expect(auth.isLoggedIn).toBe(false);
    expect(clearToken).toHaveBeenCalled();
  });

  it('marks the session logged-in before token persistence finishes', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(setToken).mockImplementationOnce(async (token: string) => {
      await gate;
      memory.set('pl_token', token);
    });

    const auth = useAuthStore();
    const pending = auth.setAuth('token-race', 'bob', false);

    expect(auth.isLoggedIn).toBe(true);
    expect(auth.currentUser).toBe('bob');

    release();
    await pending;
    expect(setToken).toHaveBeenCalledWith('token-race');
  });

  it('hydrates token from storage before user hydration', async () => {
    memory.set('pl_token', 'demo-token');
    const auth = useAuthStore();
    await auth.hydrateFromStorage();

    expect(getToken).toHaveBeenCalled();
    expect(auth.token).toBe('demo-token');
    expect(auth.currentUser).toBeNull();
    expect(auth.isLoggedIn).toBe(false);
  });
});

it('expires the old identity immediately and orders logout after pending token writes', async () => {
  setActivePinia(createPinia());
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  vi.mocked(setToken).mockImplementationOnce(async token => {
    await gate;
    memory.set('pl_token', token);
  });
  const auth = useAuthStore();
  const login = auth.setAuth('first', 'alice', false, 42);
  expect(auth.userId).toBe(42);
  const version = auth.sessionVersion;
  const leaving = auth.logout();
  expect(auth.userId).toBeNull();
  expect(auth.sessionVersion).toBeGreaterThan(version);
  release();
  await Promise.all([login, leaving]);
  expect(memory.has('pl_token')).toBe(false);
});
