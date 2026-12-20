import { appendActivityDigestSchema, type AppendActivityDigestInput } from '@plainlist/shared';
import type { PoolConnection } from 'mysql2/promise';
import { decodeJson } from '../../db/json';

export async function discardUpload(db: PoolConnection, userId: number, key: string) {
  await db.query('DELETE FROM activity_upload_batches WHERE user_id = ? AND idempotency_key = ?', [userId, key]);
}

// Every part is a validated, bounded digest. Visibility changes only when the
// last part and the complete replacement commit in the same transaction.
export async function assembleUpload(db: PoolConnection, userId: number, part: AppendActivityDigestInput) {
  const { batch, idempotencyKey } = part;
  if (!batch) return part;
  if (part.sourceType !== 'chatgpt-local-sync' || !part.dailySemanticFacts?.length) {
    throw Object.assign(new Error('invalid local batch'), { status: 400 });
  }
  const { index, count, uploadId } = batch;
  if (!index) {
    await discardUpload(db, userId, idempotencyKey);
    await db.query('DELETE FROM activity_upload_batches WHERE user_id = ? AND updated_at < CURRENT_TIMESTAMP - INTERVAL 1 DAY', [userId]);
  }
  if (index < count - 1) {
    await db.query(
      `INSERT INTO activity_upload_batches (user_id, idempotency_key, upload_id, batch_index, payload)
       VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE upload_id = VALUES(upload_id), payload = VALUES(payload)`,
      [userId, idempotencyKey, uploadId, index, JSON.stringify(part)]);
    return null;
  }
  const [rows] = await db.query(
    `SELECT payload FROM activity_upload_batches WHERE user_id = ? AND idempotency_key = ? AND upload_id = ?
     ORDER BY batch_index FOR UPDATE`, [userId, idempotencyKey, uploadId]);
  const parts = (rows as Array<{ payload: unknown }>).map(({ payload }, offset) => {
    const item = decodeJson(appendActivityDigestSchema, payload);
    if (item?.batch?.count !== count || item.batch.index !== offset || item.batch.uploadId !== uploadId
        || item.sourceExternalId !== part.sourceExternalId || item.idempotencyKey !== idempotencyKey) {
      throw Object.assign(new Error('inconsistent digest batch'), { status: 409 });
    }
    return item;
  });
  if (parts.length !== index) throw Object.assign(new Error('incomplete digest batch'), { status: 409 });
  parts.push(part);
  const merged = { ...part,
    localFacts: parts.flatMap(item => item.localFacts ?? []),
    dailySemanticFacts: parts.flatMap(item => item.dailySemanticFacts ?? []),
    activities: parts.flatMap(item => item.activities),
    outputs: parts.flatMap(item => item.outputs),
  };
  delete merged.batch;
  await discardUpload(db, userId, idempotencyKey);
  return merged;
}
