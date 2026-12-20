import { z } from 'zod';
import { createHash } from 'node:crypto';
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type { AuthenticatedUser, PlanBatch, PlanRecord, PlanSnapshot, TrashedPlan } from '@plainlist/shared';
import { env } from '../../config/env';
import { createPlanSchema, createReviewClock, planBatchSchema, planIdParamSchema, dateKeySchema, shiftDateKey, toDateKey, updatePlanSchema } from '@plainlist/shared';
import { pool } from '../../db/pool';
import { withTransaction } from '../../db/transaction';
import { invalidateReviewDates, invalidateReviewRange } from '../reviews/invalidateReviewDates';

function serviceError(status: number, message: string): Error & { status: number } {
  return Object.assign(new Error(message), { status });
}

interface PlanRow {
  id: number;
  type: 'habit' | 'todo';
  name: string;
  description?: string | null;
  duration_minutes?: number | null;
  time: string;
  sort_order: number;
  scheduled_date?: string | Date | null;
  visible_from?: string | Date | null;
  stopped_from?: string | Date | null;
  checked_days?: number;
}

/**
 * The pool is configured with dateStrings for DATE columns, so values arrive
 * as 'YYYY-MM-DD'. The Date branch is a safety net and MUST use local time —
 * toISOString() would shift the day for non-UTC server timezones.
 */
function toLocalDateKey(value: string | Date | null | undefined): string | null {
  if (!value) {
    return null;
  }

  if (value instanceof Date) {
    return toDateKey(value);
  }

  const text = String(value).slice(0, 10);
  return text || null;
}

const PLAN_SELECT = `
  SELECT p.id, p.type, p.name, p.description, p.duration_minutes, p.time, p.sort_order, p.scheduled_date, p.stopped_from,
         COUNT(CASE WHEN c.done = 1 OR c.actual_minutes IS NOT NULL THEN 1 END) AS checked_days,
         DATE_FORMAT(p.deleted_at + INTERVAL 30 DAY, '%Y-%m-%dT%H:%i:%sZ') AS restore_until,
         DATE_FORMAT(LEAST(DATE(p.created_at), COALESCE(MIN(c.check_date), DATE(p.created_at))), '%Y-%m-%d') AS visible_from
  FROM plans p
  LEFT JOIN checks c ON c.plan_id = p.id
`;

function mapPlan(row: PlanRow): PlanRecord {
  return {
    id: row.id,
    type: row.type,
    name: row.name,
    description: row.description ?? null,
    durationMinutes: row.duration_minutes ?? null,
    time: row.time,
    sortOrder: row.sort_order,
    scheduledDate: row.type === 'todo' ? toLocalDateKey(row.scheduled_date) : null,
    visibleFrom: toLocalDateKey(row.visible_from),
    stoppedFrom: toLocalDateKey(row.stopped_from),
    checkedDays: Number(row.checked_days ?? 0),
  };
}

async function selectPlans(user: AuthenticatedUser, planId?: number, db: Pick<PoolConnection, 'query'> = pool): Promise<PlanRecord[]> {
  const conditions = ['p.user_id = ?', 'p.deleted_at IS NULL'];
  const values: unknown[] = [user.id];

  if (planId !== undefined) {
    conditions.push('p.id = ?');
    values.push(planId);
  }

  const [rows] = await db.query(
    `${PLAN_SELECT} WHERE ${conditions.join(' AND ')} GROUP BY p.id ORDER BY p.time, p.sort_order, p.id`,
    values,
  );

  if (!Array.isArray(rows)) {
    return [];
  }

  return rows.map((row) => mapPlan(row as PlanRow));
}

export async function listPlans(user: AuthenticatedUser): Promise<PlanRecord[]> {
  return selectPlans(user);
}

const clock = createReviewClock({ timezone: env.APP_TIME_ZONE });

async function insertPlan(
  db: PoolConnection,
  userId: number,
  item: PlanBatch['items'][number],
  day: string,
): Promise<number> {
  const [result] = await db.query<ResultSetHeader>(
    'INSERT INTO plans (user_id, type, name, description, duration_minutes, time, scheduled_date) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [userId, item.type, item.name, item.description ?? null, item.durationMinutes ?? null, item.time,
      item.type === 'todo' ? day : null],
  );
  return result.insertId;
}

// The account row serializes competing requests (including the first use of a
// key). Save IDs only, so a retry cannot resurrect deleted or stale plan data.
async function writeOnce<T>(
  user: AuthenticatedUser,
  input: { operationId?: string },
  write: (db: PoolConnection) => Promise<number[]>,
  read: (db: PoolConnection, ids: number[]) => Promise<T>,
): Promise<T> {
  const { operationId } = input;
  const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  return withTransaction(async db => {
    const [users] = await db.query<RowDataPacket[]>('SELECT id FROM users WHERE id = ? FOR UPDATE', [user.id]);
    if (!users.length) throw serviceError(401, '用户已失效，请重新登录。');

    let ids: number[] | undefined;
    if (operationId) {
      const [rows] = await db.query<RowDataPacket[]>(
        'SELECT request_hash, plan_ids FROM plan_operations WHERE user_id = ? AND operation_id = ? FOR UPDATE',
        [user.id, operationId],
      );
      if (rows.length) {
        const receipt = rows[0];
        if (receipt.request_hash !== hash) throw serviceError(409, '本次操作内容已改变，请重新提交。');
        ids = typeof receipt.plan_ids === 'string' ? JSON.parse(receipt.plan_ids) : receipt.plan_ids;
      }
    }
    if (!ids) {
      ids = await write(db);
      if (operationId) {
        await db.query(
          'INSERT INTO plan_operations (user_id, operation_id, request_hash, plan_ids) VALUES (?, ?, ?, ?)',
          [user.id, operationId, hash, JSON.stringify(ids)],
        );
      }
    }
    return read(db, ids);
  });
}

export async function createPlan(user: AuthenticatedUser, payload: unknown): Promise<PlanRecord> {
  const input = createPlanSchema.parse(payload);
  return writeOnce(
    user, input,
    async (db) => {
      const day = input.scheduledDate ?? clock.currentDateKey();
      const id = await insertPlan(db, user.id, input, day);
      if (input.type === 'todo' && day < clock.currentDateKey()) {
        await invalidateReviewDates(db, user.id, [day]);
      }
      return [id];
    },
    async (db, [id]) => {
      const [plan] = await selectPlans(user, id, db);
      if (!plan) throw serviceError(409, '该计划已被删除，请刷新列表。');
      return plan;
    },
  );
}

function assertToday(day: string): void {
  if (day !== clock.currentDateKey()) throw serviceError(409, '日期已变化，请重新整理今天的清单。');
}

async function clearPreviewedTodos(db: PoolConnection, input: PlanBatch): Promise<void> {
  const { userId, day, expected } = input;
  // Lock all checks, including older dates. Converting a habit into a todo
  // must not make its historical check-ins eligible for cascading deletion.
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT p.id, p.name, p.time, p.description, p.duration_minutes, c.check_date, c.done, c.actual_minutes
     FROM plans p LEFT JOIN checks c ON c.plan_id = p.id
     WHERE p.user_id = ? AND p.deleted_at IS NULL AND p.type = 'todo' AND p.scheduled_date = ?
     ORDER BY p.id FOR UPDATE`,
    [userId, day],
  );
  const protectedIds = new Set(rows.filter(row =>
    row.done || row.actual_minutes != null || (row.check_date && toLocalDateKey(row.check_date) !== day),
  ).map(row => row.id));
  const actual: PlanSnapshot[] = rows.filter(row => !protectedIds.has(row.id)).map(row => ({
    id: row.id, name: row.name, time: row.time,
    description: row.description ?? null, durationMinutes: row.duration_minutes ?? null,
  }));
  const byId = (a: PlanSnapshot, b: PlanSnapshot) => a.id - b.id;
  if (JSON.stringify(actual) !== JSON.stringify([...expected].sort(byId))) {
    throw serviceError(409, '任务已变化或包含历史打卡，请刷新清单后重新确认。');
  }

  assertToday(day);
  const [result] = await db.query<ResultSetHeader>(
    "DELETE FROM plans WHERE user_id = ? AND deleted_at IS NULL AND type = 'todo' AND scheduled_date = ? AND id IN (?)",
    [userId, day, actual.map(row => row.id)],
  );
  if (result.affectedRows !== actual.length) throw serviceError(409, '任务已变化，请刷新清单后重新确认。');
}

export async function applyPlanBatch(user: AuthenticatedUser, payload: unknown): Promise<PlanRecord[]> {
  const input = planBatchSchema.parse(payload);
  if (input.userId !== user.id) throw serviceError(409, '账号已变化，请重新整理清单。');
  return writeOnce(user, input, async (db) => {
    assertToday(input.day);
    if (input.mode !== 'append') await clearPreviewedTodos(db, input);
    const ids: number[] = [];
    for (const item of input.items) {
      ids.push(await insertPlan(db, user.id, item, input.day));
    }
    assertToday(input.day);
    return ids;
  }, (db) => selectPlans(user, undefined, db));
}

export async function updatePlan(user: AuthenticatedUser, planIdInput: unknown, payload: unknown): Promise<PlanRecord> {
  const { id } = planIdParamSchema.parse(planIdInput);
  const input = updatePlanSchema.parse(payload);

  const fields: string[] = [];
  const values: unknown[] = [];

  if (input.name !== undefined) {
    fields.push('name = ?');
    values.push(input.name);
  }
  if (input.description !== undefined) {
    fields.push('description = ?');
    values.push(input.description);
  }
  if (input.durationMinutes !== undefined) {
    fields.push('duration_minutes = ?');
    values.push(input.durationMinutes);
  }
  if (input.type !== undefined) {
    fields.push('type = ?');
    values.push(input.type);
    if (input.type === 'habit') {
      fields.push('scheduled_date = NULL');
    } else if (input.type === 'todo') {
      fields.push('scheduled_date = COALESCE(scheduled_date, ?)');
      values.push(clock.currentDateKey());
    }
  }
  if (input.time !== undefined) {
    fields.push('time = ?');
    values.push(input.time);
  }

  if (fields.length === 0) {
    throw serviceError(400, 'no fields to update');
  }

  values.push(id, user.id);
  return withTransaction(async db => {
    const previous = await lockPlan(db, user, id);
    // Both type changes and check-ins lock the same plan row. Check the
    // current count inside that lock, including days with recorded minutes.
    if (input.type !== undefined && input.type !== previous.type && previous.checkedDays) {
      throw serviceError(409, '该计划已有打卡或时长记录。更改类型会影响历史统计，请保留原计划并另建一项。');
    }
    const [result] = await db.query<ResultSetHeader>(
      `UPDATE plans SET ${fields.join(', ')} WHERE id = ? AND user_id = ? AND deleted_at IS NULL AND stopped_from IS NULL`,
      values,
    );
    if (!result.affectedRows) throw serviceError(409, '计划状态已变化，请刷新后重试。');
    const updated = await requirePlan(user, id, db);
    if (updated.type !== previous.type) await invalidatePlan(db, user.id, previous);
    await invalidatePlan(db, user.id, updated);
    return updated;
  });
}


const restorable = 'deleted_at > UTC_TIMESTAMP() - INTERVAL 30 DAY';
const stopRequest = z.object({ day: dateKeySchema });
const restoreRequest = z.object({ source: z.enum(['trash', 'stopped']) });
const trashQuery = z.object({ checkedDays: z.coerce.number().int().nonnegative().optional() });

export async function listTrashedPlans(user: AuthenticatedUser): Promise<TrashedPlan[]> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `${PLAN_SELECT} WHERE p.user_id = ? AND p.${restorable}
     GROUP BY p.id ORDER BY p.deleted_at DESC, p.id`, [user.id],
  );
  return rows.map(row => ({ ...mapPlan(row as PlanRow), restoreUntil: row.restore_until }));
}

async function requirePlan(user: AuthenticatedUser, id: number, db: Pick<PoolConnection, 'query'>) {
  const [plan] = await selectPlans(user, id, db);
  if (!plan) throw serviceError(404, '计划不存在或已移入回收站。');
  return plan;
}

// Lock before reading the count or history interval. Checks take the same
// plan lock, so new check-ins cannot invalidate a confirmed count mid-write.
async function lockPlan(db: PoolConnection, user: AuthenticatedUser, id: number) {
  const [rows] = await db.query<RowDataPacket[]>(
    'SELECT p.id FROM plans p WHERE p.user_id = ? AND p.id = ? AND p.deleted_at IS NULL FOR UPDATE',
    [user.id, id],
  );
  if (!rows.length) throw serviceError(404, '计划不存在或已移入回收站。');
  return requirePlan(user, id, db);
}

export function getPlanImpact(user: AuthenticatedUser, params: unknown) {
  return requirePlan(user, planIdParamSchema.parse(params).id, pool);
}

async function invalidatePlan(db: PoolConnection, userId: number, plan: PlanRecord) {
  const today = clock.currentDateKey();
  if (plan.type === 'todo') {
    if (plan.scheduledDate && plan.scheduledDate <= today) {
      await invalidateReviewDates(db, userId, [plan.scheduledDate]);
    }
    return;
  }
  const through = plan.stoppedFrom ? shiftDateKey(plan.stoppedFrom, -1) : today;
  if (plan.visibleFrom && plan.visibleFrom <= through) {
    await invalidateReviewRange(db, userId, plan.visibleFrom, through);
  }
}

export async function stopHabit(user: AuthenticatedUser, params: unknown, payload: unknown) {
  const { id } = planIdParamSchema.parse(params);
  const { day } = stopRequest.parse(payload);
  return withTransaction(async db => {
    assertToday(day);
    const [result] = await db.query<ResultSetHeader>(
      `UPDATE plans SET stopped_from = ? WHERE id = ? AND user_id = ?
       AND type = 'habit' AND stopped_from IS NULL AND deleted_at IS NULL`, [day, id, user.id],
    );
    if (!result.affectedRows) throw serviceError(409, '习惯状态已改变，请刷新后重试。');
    await invalidateReviewDates(db, user.id, [day]);
    return requirePlan(user, id, db);
  });
}

export async function restorePlan(user: AuthenticatedUser, params: unknown, payload: unknown) {
  const { id } = planIdParamSchema.parse(params);
  const { source } = restoreRequest.parse(payload);
  return withTransaction(async db => {
    const change = source === 'trash'
      ? `SET deleted_at = NULL WHERE id = ? AND user_id = ? AND ${restorable}`
      : "SET stopped_from = NULL WHERE id = ? AND user_id = ? AND type = 'habit' AND stopped_from IS NOT NULL AND deleted_at IS NULL";
    const [result] = await db.query<ResultSetHeader>(`UPDATE plans ${change}`, [id, user.id]);
    if (!result.affectedRows) throw serviceError(409, '计划状态已变化或恢复期已结束，请刷新。');
    const restored = await requirePlan(user, id, db);
    await invalidatePlan(db, user.id, restored);
    return restored;
  });
}

export async function deletePlan(user: AuthenticatedUser, params: unknown, query: unknown = {}): Promise<void> {
  const { id } = planIdParamSchema.parse(params);
  const { checkedDays } = trashQuery.parse(query);
  await withTransaction(async db => {
    const plan = await lockPlan(db, user, id);
    if (checkedDays !== undefined && checkedDays !== plan.checkedDays) {
      throw serviceError(409, '打卡记录已变化，请重新确认删除。');
    }
    await db.query(
      'UPDATE plans SET deleted_at = UTC_TIMESTAMP() WHERE id = ? AND user_id = ? AND deleted_at IS NULL',
      [id, user.id],
    );
    await invalidatePlan(db, user.id, plan);
  });
}
