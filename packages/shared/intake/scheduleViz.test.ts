import { describe, expect, it } from 'vitest';
import { buildTimelineBlocksFromItems, resolveIntakeDuration, scheduleSlot, slotsOverlap } from './scheduleViz';

const base = { time: '09:00', name: '读书', type: 'todo' as const };
const day = '2026-12-31';

describe('schedule preview and storage', () => {
  it.each<[string, number | null]>([
    ['连续两小时', 120], ['至少 2 个小时', 120], ['连续1.5小时', 90], ['25 分钟', 25],
    ['持续半小时', 30], ['连续一小时十五分钟', 75], ['记得休息', null],
    ['提前 15 分钟提醒', null], ['2 小时后出发', null], ['连续2小时，提前15分钟提醒', 120],
    ['持续一个半小时', 90], ['时长：2h', 120],
  ])('reads %s once without inventing a default duration', (note, minutes) => {
    expect(resolveIntakeDuration({ ...base, note })).toBe(minutes);
  });

  it('preserves short durations, end-of-day boundaries and explicit edits', () => {
    const items = [
      { ...base, why: '09:15', note: '连续两小时' },
      { ...base, time: '23:40', why: '00:30' },
      { ...base, time: '23:45', durationMinutes: 15 },
      { ...base, time: '23:55', durationMinutes: null, why: '00:30' },
    ];
    expect(buildTimelineBlocksFromItems(items, day)).toMatchObject([
      { kind: 'item', dateKey: day, durationMinutes: 15, end: '09:15' },
      { kind: 'item', durationMinutes: 50, end: '00:30', crossesMidnight: true },
      { kind: 'item', durationMinutes: 15, end: '00:00', crossesMidnight: true },
      { kind: 'point', durationMinutes: null, end: '23:55' },
    ]);
    expect(scheduleSlot(day, '99:99', 15)).toBeNull();
    expect(scheduleSlot(day, '10:00', 1441)).toBeNull();
  });

  it('detects point and range conflicts across midnight while excluding adjacent endpoints', () => {
    const late = scheduleSlot(day, '23:30', 60)!;
    const point = scheduleSlot(day, '23:30', null)!;
    expect(slotsOverlap(late, point)).toBe(true);
    expect(slotsOverlap(point, point)).toBe(true);
    expect(slotsOverlap(late, scheduleSlot('2027-01-01', '00:20', 30)!)).toBe(true);
    expect(slotsOverlap(late, scheduleSlot('2027-01-01', '00:30', 30)!)).toBe(false);
    expect(slotsOverlap(late, scheduleSlot(day, '00:20', 30)!)).toBe(false);
  });
});
