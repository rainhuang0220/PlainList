import { afterEach, expect, it, vi } from 'vitest';
import { toDateKey } from '@plainlist/shared';
import { businessNow, businessInstant, setBusinessZone } from './businessTime';
import { createLocalDayClock } from './localDayClock';
import { buildReminderSchedules } from '../notifications/planReminders';

afterEach(() => { setBusinessZone(); vi.useRealTimers(); });

it('uses one Sunday and Monday boundary for the editor, views and reminders east and west of the server', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse('2026-12-20T15:59:59.900Z'));
  setBusinessZone('Asia/Shanghai');
  const clock = createLocalDayClock();
  const changed = vi.fn();
  clock.subscribe(changed);
  clock.start();
  expect(toDateKey(businessNow())).toBe('2026-12-20');
  const items = buildReminderSchedules([{ type: 'todo', name: 'next', id: 1, scheduledDate: '2026-12-21', time: '00:01' }]);
  expect(items[0].at.toISOString()).toBe('2026-12-20T16:01:00.000Z');
  await vi.advanceTimersByTimeAsync(100);
  expect(changed).toHaveBeenCalledExactlyOnceWith('2026-12-21');
  setBusinessZone('America/New_York');
  clock.handleForeground();
  expect(changed).toHaveBeenLastCalledWith('2026-12-20');
  clock.stop();
});

it('does not shift missing DST times or duplicate ambiguous reminders', () => {
  setBusinessZone('America/New_York');
  expect(businessInstant('2026-03-08', '02:30')).toBeNull();
  expect(businessInstant('2026-03-08', '03:30')?.toISOString()).toBe('2026-03-08T07:30:00.000Z');
  expect(businessInstant('2026-11-01', '01:30')?.toISOString()).toBe('2026-11-01T05:30:00.000Z');
});
