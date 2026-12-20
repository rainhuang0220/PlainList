import { dateKeySchema, timeSchema } from '../schemas/plans';
import { toDateKey } from '../date';
import type { AiIntakeItem } from '../types';
import {
  formatTime,
  parseIntakeHour,
  findOpenSlot,
  parseScheduleContext,
  timeToMinutes,
  type TimeRange,
} from './scheduleParse';

export type TimelineBlockKind = 'occupied' | 'suggested' | 'item' | 'point';

export interface TimelineBlock {
  id: string;
  kind: TimelineBlockKind;
  label: string;
  start: string;
  end: string;
  meta?: string;
  priority?: string;
}

export const DAY_VIEW_START = 8 * 60;
export const DAY_VIEW_END = 23 * 60;

export const SEGMENT_PALETTE = [
  '#2d6a4f',
  '#1d3557',
  '#b5651d',
  '#6a4c93',
  '#bc4749',
  '#0077b6',
  '#9b2226',
  '#386641',
];

export function minutesToPercent(minutes: number, dayStart = DAY_VIEW_START, dayEnd = DAY_VIEW_END): number {
  const span = dayEnd - dayStart;
  return Math.min(100, Math.max(0, ((minutes - dayStart) / span) * 100));
}

export function blockWidthPercent(start: string, end: string, dayStart = DAY_VIEW_START, dayEnd = DAY_VIEW_END): number {
  const left = minutesToPercent(timeToMinutes(start), dayStart, dayEnd);
  const right = minutesToPercent(timeToMinutes(end), dayStart, dayEnd);
  return Math.max(1.5, right - left);
}

export function blockLeftPercent(start: string, dayStart = DAY_VIEW_START, dayEnd = DAY_VIEW_END): number {
  return minutesToPercent(timeToMinutes(start), dayStart, dayEnd);
}

/** Convert legacy end-time hints once. Editing a start then keeps the chosen duration. */
export function resolveIntakeDuration(item: AiIntakeItem): number | null {
  if (item.durationMinutes !== undefined) return item.durationMinutes;
  if (item.why && timeSchema.safeParse(item.why).success && timeSchema.safeParse(item.time).success) {
    const delta = (timeToMinutes(item.why) - timeToMinutes(item.time) + 1440) % 1440;
    if (delta) return delta;
  }
  // Only infer a standalone or explicitly introduced duration. A lead time
  // such as "提前15分钟提醒" must never turn into a saved appointment length.
  const note = (item.note ?? '').trim().replace(/^.*?(?:连续|持续|至少|时长|耗时|预计)\s*[:：]?\s*/, '');
  const hours = note.match(/^(\d+(?:\.\d+)?|[零一二两俩三四五六七八九十]+|半)\s*个?\s*(半)?\s*(?:小时|钟头|h\b)/i);
  const remainder = note.slice(hours?.[0].length ?? 0).trim();
  const minutes = remainder.match(/^(\d+|[零一二两俩三四五六七八九十]+)\s*分钟/);
  if (/^(前|后)/.test(remainder.slice(minutes?.[0].length ?? 0).trim())) return null;
  const h = !hours ? 0 : hours[1] === '半' ? 0.5 : Number(hours[1]) || parseIntakeHour(hours[1]) || 0;
  const m = minutes ? parseIntakeHour(minutes[1]) ?? 0 : 0;
  const total = h * 60 + (hours?.[2] ? 30 : 0) + m;
  return Number.isInteger(total) && total > 0 && total <= 1440 ? total : null;
}

export interface ScheduleSlot {
  dateKey: string;
  start: string;
  end: string;
  durationMinutes: number | null;
  startMinute: number;
  endMinute: number;
  crossesMidnight: boolean;
}

/** Wall-clock minutes relative to the selected calendar day, not elapsed milliseconds. */
export function scheduleSlot(dateKey: string, start: string, durationMinutes: number | null): ScheduleSlot | null {
  if (!dateKeySchema.safeParse(dateKey).success || !timeSchema.safeParse(start).success) return null;
  if (durationMinutes !== null && (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 1440)) return null;
  const startMinute = timeToMinutes(start);
  const endMinute = startMinute + (durationMinutes ?? 0);
  return {
    dateKey, start, durationMinutes, startMinute, endMinute, crossesMidnight: endMinute >= 1440,
    end: formatTime(Math.floor(endMinute / 60), endMinute % 60),
  };
}

export function slotsOverlap(a: ScheduleSlot, b: ScheduleSlot): boolean {
  // Compare calendar coordinates; adjacent endpoints don't overlap. A point
  // occupies its own minute for comparison only, never for display or storage.
  const offset = a.dateKey === b.dateKey ? 0 : (Date.parse(b.dateKey) - Date.parse(a.dateKey)) / 60000;
  return a.startMinute < offset + b.startMinute + (b.durationMinutes ?? 1)
    && offset + b.startMinute < a.startMinute + (a.durationMinutes ?? 1);
}

export function buildTimelineBlocksFromItems(items: AiIntakeItem[], dateKey = toDateKey(new Date())): (TimelineBlock & ScheduleSlot)[] {
  return [...items]
    .sort((left, right) => (left.order ?? 99) - (right.order ?? 99) || left.time.localeCompare(right.time))
    .flatMap((item, index) => {
      const slot = scheduleSlot(dateKey, item.time, resolveIntakeDuration(item));
      if (!slot) return [];
      return [{
        ...slot,
        id: 'item-' + index,
        kind: slot.durationMinutes == null ? 'point' as const : 'item' as const,
        label: item.name,
        meta: [item.note, item.why].filter(Boolean).join(' · ') || undefined,
        priority: item.priority,
      }];
    });
}

/** @deprecated Use buildTimelineBlocksFromItems for UI viz — only shows final list items. */
export function buildTimelineBlocks(text: string, items: AiIntakeItem[] = []): TimelineBlock[] {
  if (items.length > 0) {
    return buildTimelineBlocksFromItems(items);
  }

  const { occupied, durations } = parseScheduleContext(text);
  const blocks: TimelineBlock[] = [];

  for (const [index, block] of occupied.entries()) {
    blocks.push({
      id: `occupied-${index}`,
      kind: 'occupied',
      label: block.label,
      start: block.start,
      end: block.end,
      meta: '固定占用',
    });
  }

  for (const [index, task] of durations.entries()) {
    const slot = findOpenSlot(occupied, task.hours);
    if (slot) {
      blocks.push({
        id: `suggested-${index}`,
        kind: 'suggested',
        label: task.label,
        start: slot.start,
        end: slot.end,
        meta: `建议空档 · 连续${task.hours}小时`,
      });
    }
  }

  return blocks.sort((left, right) => timeToMinutes(left.start) - timeToMinutes(right.start));
}

export interface ProcessedItemCard {
  order: number;
  name: string;
  time: string;
  endTime?: string;
  type: AiIntakeItem['type'];
  note?: string;
  priority?: string;
}

export function buildProcessedItemCards(items: AiIntakeItem[], dateKey = toDateKey(new Date())): ProcessedItemCard[] {
  return [...items]
    .sort((left, right) => {
      const leftOrder = left.order ?? 99;
      const rightOrder = right.order ?? 99;
      if (leftOrder !== rightOrder) return leftOrder - rightOrder;
      return left.time.localeCompare(right.time);
    })
    .map((item) => {
      const slot = scheduleSlot(dateKey, item.time, resolveIntakeDuration(item));
      return {
        order: item.order ?? 0,
        name: item.name,
        time: item.time,
        endTime: slot?.durationMinutes ? slot.end : undefined,
        type: item.type,
        note: item.note,
        priority: item.priority,
      };
    });
}

export function timeToTodayMs(time: string, referenceDate = new Date()): number {
  const [hour, minute] = time.split(':').map(Number);
  const date = new Date(referenceDate);
  date.setHours(hour, minute, 0, 0);
  return date.getTime();
}

export function dayViewportBounds(referenceDate = new Date()): { min: number; max: number } {
  const start = new Date(referenceDate);
  start.setHours(8, 0, 0, 0);
  const end = new Date(referenceDate);
  end.setHours(23, 0, 0, 0);
  return { min: start.getTime(), max: end.getTime() };
}

export function occupiedRangesFromContext(occupied: TimeRange[]): TimeRange[] {
  return [...occupied].sort((a, b) => timeToMinutes(a.start) - timeToMinutes(b.start));
}
