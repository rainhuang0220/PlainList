import { USER_SETTING_KEYS, aiUserSettingsSchema } from '@plainlist/shared';
import type { Pool, RowDataPacket } from 'mysql2/promise';

const preferences = aiUserSettingsSchema.pick({ model: true, intakeModel: true, timeoutMs: true });

interface LegacySetting extends RowDataPacket {
  user_id: number;
  value: string;
  revision: string;
}

/**
 * Older releases copied the signup key into user settings. Match in memory so
 * neither SQL parameters nor driver errors contain the server credentials.
 * This pass is idempotent and can be repeated with the old keys before rotation.
 */
export async function migrateAiSettings(
  pool: Pick<Pool, 'query'>,
  env: { AI_USER_DEFAULT_API_KEY?: string; AI_REVIEW_API_KEY?: string },
): Promise<void> {
  const signupKey = env.AI_USER_DEFAULT_API_KEY?.trim();
  const fallbackKey = env.AI_REVIEW_API_KEY?.trim();
  const keys = new Set([signupKey, fallbackKey].filter(key => key && key !== 'your-api-key'));
  if (!keys.size) return;

  let afterUserId = 0;
  for (;;) {
    const [rows] = await pool.query<LegacySetting[]>(
      `SELECT user_id, value, SHA2(value, 256) AS revision FROM user_settings
       WHERE key_name = ? AND user_id > ? ORDER BY user_id LIMIT 200`,
      [USER_SETTING_KEYS.aiSettings, afterUserId],
    );
    for (const row of rows) {
      let legacy: unknown;
      try {
        legacy = JSON.parse(row.value);
      } catch {
        continue;
      }
      if (!legacy || typeof legacy !== 'object' || !('apiKey' in legacy) || typeof legacy.apiKey !== 'string') continue;
      const key = legacy.apiKey.trim();
      if (!keys.has(key)) continue;

      const useServerDefault = key === signupKey;
      const parsed = preferences.safeParse(legacy);
      const value = parsed.success && useServerDefault
        ? { useServerDefault, ...parsed.data }
        : { useServerDefault };
      // A concurrent edit to the user's BYOK settings must win.
      await pool.query(
        `UPDATE user_settings SET value = ?
         WHERE user_id = ? AND key_name = ? AND SHA2(value, 256) = ?`,
        [JSON.stringify(value), row.user_id, USER_SETTING_KEYS.aiSettings, row.revision],
      );
    }
    if (rows.length < 200) return;
    afterUserId = rows[rows.length - 1].user_id;
  }
}
