import type { PoolConnection } from 'mysql2/promise';
import { pool } from '../../db/pool';

export async function invalidateProfileCorpus(db: PoolConnection, userId: number) {
  await db.query(
    `INSERT INTO user_profile_corpus (user_id, revision) VALUES (?, 1)
     ON DUPLICATE KEY UPDATE revision = revision + 1`, [userId],
  );
}

export async function profileRevision(userId: number, lock?: PoolConnection): Promise<number> {
  const [rows] = await (lock ?? pool).query(
    'SELECT revision FROM user_profile_corpus WHERE user_id = ?' + (lock ? ' FOR UPDATE' : ''), [userId],
  );
  return Number((rows as Array<{ revision: number }>)[0]?.revision ?? 0);
}
