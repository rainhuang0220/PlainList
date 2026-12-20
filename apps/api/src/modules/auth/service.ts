import bcrypt from 'bcryptjs';
import type { AuthSuccessResponse, AuthenticatedUser } from '@plainlist/shared';
import { DEMO_ACCOUNT, loginSchema, registerSchema } from '@plainlist/shared';
import { pool } from '../../db/pool';
import { signToken } from '../../middleware/auth';
import { seedDefaultAiSettings } from '../ai-intake/settings';

const SALT_ROUNDS = 10;

function serviceError(status: number, message: string): Error & { status: number } {
  return Object.assign(new Error(message), { status });
}

function toAuthenticatedUser(row: { id: number; username: string; is_admin: number }): AuthenticatedUser {
  return {
    id: row.id,
    username: row.username,
    isAdmin: Boolean(row.is_admin),
  };
}

export async function registerUser(payload: unknown): Promise<AuthSuccessResponse> {
  const input = registerSchema.parse(payload);
  const [existing] = await pool.query('SELECT id FROM users WHERE username = ?', [input.username]);

  if (Array.isArray(existing) && existing.length > 0) {
    throw serviceError(409, 'name already taken');
  }

  const passwordHash = await bcrypt.hash(input.password, SALT_ROUNDS);
  const [result] = await pool.query('INSERT INTO users (username, password) VALUES (?, ?)', [input.username, passwordHash]);
  const user = {
    id: Number((result as { insertId: number }).insertId),
    username: input.username,
    isAdmin: false,
  };

  // 仅记录服务端默认配置引用，不复制密钥。
  // 失败不影响注册（AI 仍可走服务端 .env 兜底）。
  try {
    await seedDefaultAiSettings(user.id);
  } catch {
    console.warn('[auth] failed to seed default AI settings for new user');
  }

  return {
    token: signToken(user),
    userId: user.id,
    username: user.username,
    isAdmin: user.isAdmin,
  };
}

export async function authenticateUserCredentials(payload: unknown): Promise<AuthenticatedUser> {
  const input = loginSchema.parse(payload);
  const [rows] = await pool.query('SELECT id, username, password, is_admin FROM users WHERE username = ?', [input.username]);

  if (!Array.isArray(rows) || rows.length === 0) {
    throw serviceError(401, '用户名或密码错误。');
  }

  const user = rows[0] as { id: number; username: string; password: string; is_admin: number };
  const valid = await bcrypt.compare(input.password, user.password);
  if (!valid) {
    throw serviceError(401, '用户名或密码错误。');
  }

  return toAuthenticatedUser(user);
}

export async function loginUser(payload: unknown): Promise<AuthSuccessResponse> {
  const authenticatedUser = await authenticateUserCredentials(payload);
  return {
    token: signToken(authenticatedUser),
    userId: authenticatedUser.id,
    username: authenticatedUser.username,
    isAdmin: authenticatedUser.isAdmin,
  };
}

// Public compatibility endpoint. Never enumerate registered users or roles.
export function listAccounts() {
  return [{ username: DEMO_ACCOUNT.username }];
}
