import { describe, expect, it } from 'vitest';
import type { CheckDayState, PlanRecord } from '../types';
import { aggregateDurationStats, applyDurationPrefs, collectDurationTotals } from './aggregateHours';

describe('aggregateDurationStats', () => {
  const emptyPrefs = { hiddenPlanIds: [] as number[], merges: [] as Array<{ label: string; planIds: number[] }> };

  it('sums effective minutes as hours per visible plan-day in range', () => {
    const plans: PlanRecord[] = [
      {
        id: 1,
        type: 'todo',
        name: 'Task A',
        time: '09:00',
        sortOrder: 0,
        durationMinutes: 60,
        scheduledDate: '2026-08-10',
      },
      {
        id: 2,
        type: 'todo',
        name: 'Task B',
        time: '10:00',
        sortOrder: 1,
        durationMinutes: 30,
        scheduledDate: '2026-08-11',
      },
    ];
    const checks = {
      '1': { '2026-08-10': { done: true } },
      '2': { '2026-08-11': { done: true } },
    };

    const result = aggregateDurationStats({
      plans,
      checks,
      from: '2026-08-10',
      to: '2026-08-11',
      prefs: emptyPrefs,
    });

    expect(result.totalHours).toBeCloseTo(1.5);
    expect(result.hourRows).toEqual([
      { label: 'Task A', planIds: [1], hours: 1 },
      { label: 'Task B', planIds: [2], hours: 0.5 },
    ]);
  });

  it('skips hidden plan ids from hour rows and total', () => {
    const plans: PlanRecord[] = [
      {
        id: 1,
        type: 'todo',
        name: 'Visible',
        time: '09:00',
        sortOrder: 0,
        durationMinutes: 60,
        scheduledDate: '2026-08-10',
      },
      {
        id: 2,
        type: 'todo',
        name: 'Hidden',
        time: '10:00',
        sortOrder: 1,
        durationMinutes: 60,
        scheduledDate: '2026-08-10',
      },
    ];
    const checks = {
      '1': { '2026-08-10': { done: true } },
      '2': { '2026-08-10': { done: true } },
    };

    const result = aggregateDurationStats({
      plans,
      checks,
      from: '2026-08-10',
      to: '2026-08-10',
      prefs: { hiddenPlanIds: [2], merges: [] },
    });

    expect(result.totalHours).toBeCloseTo(1);
    expect(result.hourRows).toEqual([{ label: 'Visible', planIds: [1], hours: 1 }]);
  });

  it('merges selected plans under one label with summed hours', () => {
    const plans: PlanRecord[] = [
      {
        id: 1,
        type: 'todo',
        name: 'Alpha',
        time: '09:00',
        sortOrder: 0,
        durationMinutes: 60,
        scheduledDate: '2026-08-10',
      },
      {
        id: 2,
        type: 'todo',
        name: 'Beta',
        time: '10:00',
        sortOrder: 1,
        durationMinutes: 30,
        scheduledDate: '2026-08-10',
      },
    ];
    const checks = {
      '1': { '2026-08-10': { done: true } },
      '2': { '2026-08-10': { done: true } },
    };

    const result = aggregateDurationStats({
      plans,
      checks,
      from: '2026-08-10',
      to: '2026-08-10',
      prefs: { hiddenPlanIds: [], merges: [{ label: 'Study', planIds: [1, 2] }] },
    });

    expect(result.totalHours).toBeCloseTo(1.5);
    expect(result.hourRows).toEqual([{ label: 'Study', planIds: [1, 2], hours: 1.5 }]);
  });

  it('counts habit done days in range regardless of minutes', () => {
    const plans: PlanRecord[] = [
      {
        id: 10,
        type: 'habit',
        name: 'Meditate',
        time: '07:00',
        sortOrder: 0,
      },
    ];
    const checks = {
      '10': {
        '2026-08-10': { done: true },
        '2026-08-11': { done: true },
        '2026-08-12': { done: false },
      },
    };

    const result = aggregateDurationStats({
      plans,
      checks,
      from: '2026-08-10',
      to: '2026-08-12',
      prefs: emptyPrefs,
    });

    expect(result.habitCounts).toEqual([{ planId: 10, name: 'Meditate', count: 2 }]);
    expect(result.hourRows).toEqual([]);
    expect(result.totalHours).toBe(0);
  });

  it('rounds totalHours from total minutes once (not sum of per-row rounded hours)', () => {
    const plans: PlanRecord[] = [
      {
        id: 1,
        type: 'todo',
        name: 'A',
        time: '09:00',
        sortOrder: 0,
        durationMinutes: 20,
        scheduledDate: '2026-08-10',
      },
      {
        id: 2,
        type: 'todo',
        name: 'B',
        time: '10:00',
        sortOrder: 1,
        durationMinutes: 20,
        scheduledDate: '2026-08-10',
      },
      {
        id: 3,
        type: 'todo',
        name: 'C',
        time: '11:00',
        sortOrder: 2,
        durationMinutes: 20,
        scheduledDate: '2026-08-10',
      },
    ];
    const checks = {
      '1': { '2026-08-10': { done: true } },
      '2': { '2026-08-10': { done: true } },
      '3': { '2026-08-10': { done: true } },
    };

    const result = aggregateDurationStats({
      plans,
      checks,
      from: '2026-08-10',
      to: '2026-08-10',
      prefs: emptyPrefs,
    });

    // Per-row: 0.3 + 0.3 + 0.3 = 0.9 if summed; from total minutes: 60 → 1.0
    expect(result.hourRows.map((row) => row.hours)).toEqual([0.3, 0.3, 0.3]);
    expect(result.totalHours).toBe(1);
  });

  it('only touches existing checks in range for a sparse year', () => {
    const keysRead: string[] = [];
    const byDay = new Proxy<Record<string, CheckDayState>>(
      { '2023-12-31': { done: true }, '2024-02-29': { done: true }, '2025-01-01': { done: true } },
      { get(target, key: string) { keysRead.push(key); return target[key]; } },
    );
    const stats = aggregateDurationStats({
      plans: [{ id: 1, name: 'Read', type: 'habit', time: '', sortOrder: 1, durationMinutes: 60 }],
      checks: { '1': byDay },
      from: '2024-01-01', to: '2024-12-31', prefs: emptyPrefs,
    });
    expect(stats.totalHours).toBe(1);
    expect(keysRead).toEqual(['2024-02-29']);
  });

  it('matches day-by-day totals on a leap year including invalid, early, stopped, hidden and merged checks', () => {
    const dates = Array.from({ length: 366 }, (_, index) =>
      new Date(Date.UTC(2024, 0, index + 1)).toISOString().slice(0, 10));
    const dense = Object.fromEntries(dates.map((key, index) => [key, { done: index % 3 !== 0 }]));
    dense['2024-02-30'] = { done: true };
    const habit = { type: 'habit', time: '', sortOrder: 0, durationMinutes: 60 } as const;
    const input = {
      from: dates[0], to: dates[365],
      plans: [
        { ...habit, id: 1, name: 'Walk', visibleFrom: '2024-02-01', stoppedFrom: '2024-03-01' },
        { ...habit, id: 2, name: 'Run', type: 'todo' as const, scheduledDate: '2024-02-29' },
        { ...habit, id: 3, name: 'Hidden' },
        { ...habit, id: 4, name: 'Other' },
      ],
      checks: {
        '1': dense, '2': { ...dense, '2024-02-29': { done: true, actualMinutes: 30 } },
        '3': dense, '4': { '2024-01-01': { done: true }, '2024-12-31': { done: true } },
      },
      prefs: { hiddenPlanIds: [3], merges: [{ label: 'Exercise', planIds: [1, 2, 3] }] },
    };
    const days = dates.filter(key => key.startsWith('2024-02') && dense[key].done).length;
    const totals = collectDurationTotals(input);
    const visible = applyDurationPrefs(totals, input.prefs);
    expect(aggregateDurationStats(input)).toEqual(visible);
    expect(totals.habitCounts.find(row => row.planId === 3)?.count).toBe(244);
    expect(applyDurationPrefs(totals, emptyPrefs).totalHours).toBe(days + 246.5);
    expect(visible).toEqual({
      habitCounts: [{ planId: 1, name: 'Walk', count: days }, { planId: 4, name: 'Other', count: 2 }],
      hourRows: [
        { label: 'Exercise', planIds: [1, 2], hours: days + 0.5 },
        { label: 'Other', planIds: [4], hours: 2 },
      ],
      totalHours: days + 2.5,
    });
  });
});
