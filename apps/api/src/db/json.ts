import type { ZodType } from 'zod';

// mysql2 returns JSON columns as objects by default, but also supports strings.
export function decodeJson<T>(schema: ZodType<T>, raw: unknown): T | null {
  let value = raw;
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw); } catch { return null; }
  }
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
