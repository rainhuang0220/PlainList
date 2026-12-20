import { expect, it } from 'vitest';
import { createPlanSchema, dateKeySchema, timeSchema } from './plans';
import { weeklySummaryWeekStartSchema } from './reviews';
import { userProfileAnalyzeSchema } from './user-profile';
import { aiIntakeRequestSchema } from './ai-intake';
import { checkUpsertSchema, checksQuerySchema } from './checks';

it.each(['2026-02-29', '2026-04-31', '2026-13-01', '0000-01-01'])('rejects invalid calendar day %s across plan and check inputs', date => {
  expect(dateKeySchema.safeParse(date).success).toBe(false);
  expect(createPlanSchema.safeParse({ scheduledDate: date, time: '09:00', type: 'todo', name: 'work' }).success).toBe(false);
  expect(aiIntakeRequestSchema.safeParse({ text: 'work', referenceDate: date }).success).toBe(false);
  expect(userProfileAnalyzeSchema.safeParse({ fromDate: date }).success).toBe(false);
  expect(weeklySummaryWeekStartSchema.safeParse({ weekStart: date }).success).toBe(false);
  expect(checkUpsertSchema.safeParse({ planId: 1, date, done: true }).success).toBe(false);
});
it('accepts leap days and valid times and rejects reversed ranges', () => {
  expect(dateKeySchema.safeParse('2028-02-29').success).toBe(true);
  expect(checksQuerySchema.safeParse({ from: '2026-02-01', to: '2025-12-31' }).success).toBe(false);
  expect(['00:00', '23:59', '24:00', '09:60'].map(time => timeSchema.safeParse(time).success)).toEqual([true, true, false, false]);
});
