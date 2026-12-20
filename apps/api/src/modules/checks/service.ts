import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { AuthenticatedUser, CheckDayState, ChecksByPlan, PlanType } from '@plainlist/shared';
import { batchChecksSchema, checksQuerySchema, checkUpsertSchema, createReviewClock, isPlanVisibleOnDate } from '@plainlist/shared';
import { getMonthRange, getPreviousMonth, toDateKey } from '@plainlist/shared';
import { pool } from '../../db/pool';
import { env } from '../../config/env';
import { withTransaction } from '../../db/transaction';
import { invalidateReviewDates } from '../reviews/invalidateReviewDates';

const clock = createReviewClock({ timezone: env.APP_TIME_ZONE });

function serviceError(status: number, message: string): Error & { status: number } {
  return Object.assign(new Error(message), { status });
}

function getDefaultRange(): { from: string; to: string } {
  const now = new Date();
  const previous = getPreviousMonth(now.getFullYear(), now.getMonth());
  return {
    from: `${previous.year}-${String(previous.month + 1).padStart(2, '0')}-01`,
    to: getMonthRange(now.getFullYear(), now.getMonth()).to,
  };
}

export async function listChecks(user: AuthenticatedUser, query: unknown): Promise<ChecksByPlan> {
  const parsed = checksQuerySchema.parse(query);
  const range = parsed.from && parsed.to ? parsed : getDefaultRange();
  const [rows] = await pool.query(
    `SELECT c.plan_id, c.check_date, c.done, c.actual_minutes
     FROM checks c
     INNER JOIN plans p ON p.id = c.plan_id
     WHERE p.user_id = ? AND p.deleted_at IS NULL AND c.check_date BETWEEN ? AND ?
       AND (p.stopped_from IS NULL OR c.check_date < p.stopped_from)
     ORDER BY c.check_date`,
    [user.id, range.from, range.to],
  );

  if (!Array.isArray(rows)) {
    return {};
  }

  return rows.reduce<ChecksByPlan>((result, row) => {
    const record = row as {
      plan_id: number;
      check_date: Date | string;
      done: number;
      actual_minutes: number | null;
    };
    const planId = String(record.plan_id);
    const dateKey = record.check_date instanceof Date
      ? toDateKey(record.check_date)
      : String(record.check_date).slice(0, 10);

    if (!result[planId]) {
      result[planId] = {};
    }

    result[planId][dateKey] = {
      done: Boolean(record.done),
      actualMinutes: record.actual_minutes ?? null,
    };
    return result;
  }, {});
}

interface CheckPlan extends RowDataPacket {
  id: number;
  type: PlanType;
  duration_minutes: number | null;
  scheduled_date: string | null;
  visible_from: string;
  stopped_from: string | null;
}

type CheckInput = ReturnType<typeof checkUpsertSchema.parse>;

// Lock the owning plans first. Stop, trash and AI replace also take these
// locks, so a late write cannot land on a plan after it disappears.
async function lockCheckPlans(db: PoolConnection, userId: number, checks: CheckInput[]) {
  const ids = [...new Set(checks.map(c => c.planId))];
  const [rows] = await db.query<CheckPlan[]>(
    `SELECT p.id, p.type, p.duration_minutes, p.scheduled_date, p.stopped_from,
            DATE_FORMAT(LEAST(DATE(p.created_at), COALESCE((
              SELECT MIN(c.check_date) FROM checks c WHERE c.plan_id = p.id
            ), DATE(p.created_at))), '%Y-%m-%d') AS visible_from
     FROM plans p WHERE p.user_id = ? AND p.id IN (?) AND p.deleted_at IS NULL
     ORDER BY p.id FOR UPDATE`,
    [userId, ids],
  );
  const plans = new Map(rows.map(row => [row.id, row]));
  const today = clock.currentDateKey();
  for (const item of checks) {
    const row = plans.get(item.planId);
    if (!row) throw serviceError(403, '计划不可用，请刷新后重试。');
    if (item.date > today || !isPlanVisibleOnDate({
      type: row.type, scheduledDate: row.scheduled_date,
      visibleFrom: row.visible_from, stoppedFrom: row.stopped_from,
    }, item.date)) throw serviceError(409, '该日期不在计划可打卡范围内。');
  }
  return plans;
}

function checkCellKey(planId: number, date: string): string {
  return `${planId}|${date}`;
}

async function loadExistingActualMinutes(
  db: PoolConnection,
  cells: Array<{ planId: number; date: string }>,
): Promise<Map<string, number | null>> {
  const existing = new Map<string, number | null>();
  if (cells.length === 0) {
    return existing;
  }

  const placeholders = cells.map(() => '(?, ?)').join(', ');
  const [rows] = await db.query(
    `SELECT plan_id, check_date, actual_minutes
     FROM checks
     WHERE (plan_id, check_date) IN (${placeholders}) FOR UPDATE`,
    cells.flatMap((cell) => [cell.planId, cell.date]),
  );

  if (Array.isArray(rows)) {
    for (const row of rows) {
      const record = row as {
        plan_id: number;
        check_date: Date | string;
        actual_minutes: number | null;
      };
      const dateKey = record.check_date instanceof Date
        ? toDateKey(record.check_date)
        : String(record.check_date).slice(0, 10);
      existing.set(checkCellKey(Number(record.plan_id), dateKey), record.actual_minutes ?? null);
    }
  }

  return existing;
}

/**
 * Resolve actual_minutes for upsert:
 * 1. done=false → null
 * 2. done=true + number → that number
 * 3. done=true + omitted (undefined) → COALESCE(existing, plan duration, null)
 * 4. done=true + explicit null → COALESCE(plan duration, null) (reset to plan default)
 */
export function resolveActualMinutes(
  done: boolean,
  actualMinutes: number | null | undefined,
  planDurationMinutes: number | null | undefined,
  existingActualMinutes: number | null | undefined,
): number | null {
  if (!done) {
    return null;
  }

  if (actualMinutes != null) {
    return actualMinutes;
  }

  if (actualMinutes === undefined) {
    return existingActualMinutes ?? planDurationMinutes ?? null;
  }

  return planDurationMinutes ?? null;
}

async function writeChecks(userId: number, checks: CheckInput[]) {
  return withTransaction(async db => {
    const plans = await lockCheckPlans(db, userId, checks);
    const existing = await loadExistingActualMinutes(db, checks);
    const cells = checks.map(item => {
      const key = checkCellKey(item.planId, item.date);
      const actualMinutes = resolveActualMinutes(
        item.done, item.actualMinutes, plans.get(item.planId)?.duration_minutes, existing.get(key),
      );
      existing.set(key, actualMinutes);
      return { done: item.done, actualMinutes };
    });
    const placeholders = cells.map(() => '(?, ?, ?, ?)').join(', ');
    await db.query(
      `INSERT INTO checks (plan_id, check_date, done, actual_minutes) VALUES ${placeholders}
       ON DUPLICATE KEY UPDATE done = VALUES(done), actual_minutes = VALUES(actual_minutes)`,
      checks.flatMap((item, i) => [item.planId, item.date, item.done ? 1 : 0, cells[i].actualMinutes]),
    );
    await invalidateReviewDates(db, userId, [...new Set(checks.map(c => c.date))]);
    return cells;
  });
}

export async function upsertCheck(user: AuthenticatedUser, payload: unknown): Promise<CheckDayState> {
  const [cell] = await writeChecks(user.id, [checkUpsertSchema.parse(payload)]);
  return cell;
}

export async function upsertChecksBatch(user: AuthenticatedUser, payload: unknown): Promise<number> {
  const input = batchChecksSchema.parse(payload);
  return (await writeChecks(user.id, input.checks)).length;
}
