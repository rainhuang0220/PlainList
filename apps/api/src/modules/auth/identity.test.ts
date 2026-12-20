import type { Request, Response } from 'express';
import { authRouter } from './router';
import { expect, it, vi } from 'vitest';
import { loginUser, registerUser, listAccounts } from './service';

const query = vi.hoisted(() => vi.fn());
vi.mock('../../db/pool', () => ({ pool: { query } }));
vi.mock('../../shared/auditLog', () => ({ logAuthEvent: vi.fn() }));
vi.mock('../../middleware/auth', () => ({
  signToken: () => 'token',
  authMiddleware: (req: Request, _res: Response, next: () => void) => {
    Object.assign(req, { user: { id: 17, username: 'alice', isAdmin: false } });
    next();
  },
}));
vi.mock('../ai-intake/settings', () => ({ seedDefaultAiSettings: vi.fn() }));
vi.mock('bcryptjs', () => ({ default: { hash: () => 'hash', compare: () => true } }));

it('identifies the authenticated account by database id without widening the public list', async () => {
  const credentials = { username: 'alice', password: 'test-password' };
  const row = { id: 17, username: 'alice', is_admin: 0, password: 'hash' };
  query.mockResolvedValueOnce([[]]).mockResolvedValueOnce([{ insertId: 17 }])
    .mockResolvedValueOnce([[row]]).mockResolvedValueOnce([[row]]);
  expect(await registerUser(credentials)).toMatchObject({ userId: 17 });
  expect(await loginUser(credentials)).toMatchObject({ userId: 17 });
  query.mockClear();
  expect(await listAccounts()).toEqual([{ username: 'admin' }]);
  expect(query).not.toHaveBeenCalled();
});

it('restores the same authenticated ID through /me, ignoring any client-provided ID', async () => {
  const body = await new Promise((resolve, reject) => {
    authRouter(
      { method: 'GET', url: '/me?userId=90', headers: {} } as Request,
      { json: resolve } as unknown as Response,
      reject,
    );
  });
  expect(body).toEqual({ timeZone: process.env.APP_TIME_ZONE || 'Asia/Shanghai', userId: 17, username: 'alice', isAdmin: false });
});
