import { createReviewClock, normalizeWeekStart, shiftDateKey, type AuthenticatedUser } from '@plainlist/shared';
import type { RowDataPacket } from 'mysql2/promise';
import { env } from '../../config/env';
import { pool } from '../../db/pool';
import { recoverPendingJournals } from '../chatgpt-activity/service';
import { generateDailyDigest } from './daily';
import { generateWeeklyIntelligence } from './weekly';

const clock = createReviewClock({ timezone: env.APP_TIME_ZONE });

// Each account runs sequentially, including its model calls. Leave headroom
// in the database pool for interactive requests during historical catch-up.
export async function processActivityUsers<T>(rows: T[], run: (row: T) => Promise<void>) {
  let cursor = 0;
  let failed = 0;
  async function worker() {
    while (cursor < rows.length) {
      const row = rows[cursor++];
      try { await run(row); } catch { failed++; }
    }
  }
  await Promise.all([worker(), worker()]);
  return failed;
}

export async function catchUpActivityIntelligence(): Promise<void> {
  type AccountRow = RowDataPacket & { id: number; username: string; is_admin: number };
  const [rows] = await pool.query<AccountRow[]>('SELECT id, username, is_admin FROM users');
  if (!Array.isArray(rows)) return;
  const today = clock.currentDateKey();
  const yesterday = shiftDateKey(today, -1);
  const started = Date.now();
  let pendingDates = 0;
  const failed = await processActivityUsers(rows, async row => {
    const user: AuthenticatedUser = {
      id: Number(row.id),
      username: String(row.username),
      isAdmin: Boolean(row.is_admin),
    };
    await recoverPendingJournals(user);
    const [pending] = await pool.query(
      'SELECT date_key, revision FROM activity_recompute_queue WHERE user_id = ? AND needs_digest = 1 ORDER BY date_key', [user.id]);
    const jobs = pending as Array<{ date_key: string; revision: string }>;
    pendingDates += jobs.length;
    const dates = new Set([yesterday, ...jobs.map(job => job.date_key)]);
    const ready = new Set<string>();
    for (const date of dates) {
      if ((await generateDailyDigest(user, date)).status === 'ready') ready.add(date);
    }
    const weeks = new Set([normalizeWeekStart(today), ...[...dates].map(normalizeWeekStart)]);
    for (const week of weeks) {
      if ((await generateWeeklyIntelligence(user, week)).status !== 'ready') continue;
      for (const job of jobs) {
        if (!ready.has(job.date_key) || normalizeWeekStart(job.date_key) !== week) continue;
        await pool.query('UPDATE activity_recompute_queue SET needs_digest = 0 WHERE user_id = ? AND date_key = ? AND revision = ?',
          [user.id, job.date_key, job.revision]);
      }
    }
  });
  console.info('[activity-intelligence] catch-up', {
    accounts: rows.length, failed, pendingDates, durationMs: Date.now() - started,
  });
}

interface ActivityIntelligenceSchedulerDeps {
  catchUp: () => Promise<void>;
  millisecondsUntilNextMidnight: () => number;
  setTimer: (callback: () => void, milliseconds: number) => NodeJS.Timeout;
  clearTimer: (timer: NodeJS.Timeout) => void;
}

export function createActivityIntelligenceScheduler(deps: ActivityIntelligenceSchedulerDeps = {
  catchUp: catchUpActivityIntelligence,
  millisecondsUntilNextMidnight: () => clock.millisecondsUntilNextMidnight(),
  setTimer: (callback, milliseconds) => setTimeout(callback, milliseconds),
  clearTimer: (timer) => clearTimeout(timer),
}): () => void {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  let running = false;
  async function run() {
    if (running || stopped) return;
    running = true;
    try { await deps.catchUp(); }
    catch { console.error('[activity-intelligence] generation failed'); }
    finally { running = false; }
  }
  const schedule = () => {
    if (stopped) return;
    timer = deps.setTimer(() => {
      run();
      schedule();
    }, deps.millisecondsUntilNextMidnight());
  };
  run();
  schedule();
  return () => { stopped = true; if (timer) deps.clearTimer(timer); };
}
