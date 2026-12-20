import { describe, expect, it } from 'vitest';
import type { ChecksByPlan, PlanRecord } from '../types';
import { calendarWeeks, completionPctForDate, periodProgress, progressPct } from './completionPct';
import { aggregateDurationStats } from '../duration';

const days = Array.from({ length: 7 }, (_, i) => '2026-12-' + (14 + i));
const habit: PlanRecord = {
  id: 1, name: 'walk', type: 'habit', time: '08:00', sortOrder: 1,
  visibleFrom: days[0], durationMinutes: 30,
};
const todo: PlanRecord = { ...habit, id: 2, type: 'todo', scheduledDate: days[2] };
const checks: ChecksByPlan = {
  1: Object.fromEntries(days.map(day => [day, { done: true }])),
  2: { [days[2]]: { done: true } },
};

describe('period statistics', () => {
  it('counts seven habit dates and one scheduled task once across all denominators', () => {
    const plans = [habit, todo, { ...todo, id: 3, scheduledDate: '2026-12-13' },
      { ...todo, id: 4, scheduledDate: '2026-12-21' }];
    const result = periodProgress(plans, checks, days, days[6]);
    expect(result).toMatchObject({ done: 8, total: 8, perfectDays: 7 });
    expect(result.scores.map(({ plan, pct }) => [plan.id, pct])).toEqual([[1,100],[2,100]]);
    expect(progressPct(result.scores)).toBe(100);
    expect(progressPct([])).toBeNull();
    expect(completionPctForDate(plans, checks, days[2])).toEqual({ done: 2, total: 2, pct: 100 });
    expect(aggregateDurationStats({
      from: days[0], to: days[6], plans, checks, prefs: { hiddenPlanIds: [], merges: [] },
    }).totalHours).toBe(4);
  });

  it('drops future dates, unstarted days and out-of-period plans from rankings', () => {
    const dates = Array.from({ length: 31 }, (_, i) => '2026-12-' + String(i + 1).padStart(2, '0'));
    const plans = [{ ...habit, visibleFrom: days[6] }, { ...todo, scheduledDate: '2026-12-21' }];
    const result = periodProgress(plans, checks, dates, days[6]);
    expect(result).toMatchObject({ done: 1, total: 1, perfectDays: 1 });
    expect(result.scores).toHaveLength(1);
    expect(result.scores[0]).toMatchObject({ pct: 100, done: 1, total: 1 });
    expect(periodProgress(plans, checks, dates, '2026-11-30').scores).toEqual([]);
  });

  it('uses applicable occurrences as weights and ignores zero denominators', () => {
    const result = periodProgress([habit, todo], { 1: checks[1] }, days, days[6]);
    expect(progressPct(result.scores)).toBe(88);
    expect(result.perfectDays).toBe(6);
  });

  it.each([[2026,365], [2028,366], [2012,366]])('covers all dates in %i once, Monday through Sunday', (year, total) => {
    const weeks = calendarWeeks(year);
    const flat = weeks.flat();
    expect(new Set(flat).size).toBe(total);
    expect(flat).toHaveLength(total);
    expect(flat[0]).toBe(year + '-01-01');
    expect(flat.slice(-2)).toEqual([year + '-12-30', year + '-12-31']);
    for (const week of weeks.slice(1)) expect(new Date(week[0] + 'T12:00:00').getDay()).toBe(1);
    expect(weeks.every(week => week.length <= 7)).toBe(true);
  });
});
