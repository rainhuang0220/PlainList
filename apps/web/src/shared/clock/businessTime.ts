import { createReviewClock } from '@plainlist/shared';

let calendar: ReturnType<typeof createReviewClock> | undefined;
let formatter: Intl.DateTimeFormat | undefined;

// A login owns the calendar. Older servers don't advertise a zone.
export function setBusinessZone(zone?: string) {
  if (zone === calendar?.timezone) return;
  const next = zone ? new Intl.DateTimeFormat('en-GB', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }) : undefined;
  calendar = zone ? createReviewClock({ timezone: zone }) : undefined;
  formatter = next;
}

export function businessCalendar() { return calendar; }

// Return clock fields, not an instant. Using local setters here would silently
// normalize times inside a DST gap in the device's unrelated timezone.
export function wallTime(at = new Date()) {
  if (!formatter) return {
    year: at.getFullYear(), month: at.getMonth() + 1, day: at.getDate(),
    hour: at.getHours(), minute: at.getMinutes(), second: at.getSeconds(),
  };
  const parts = formatter.formatToParts(at);
  const read = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find(p => p.type === type)?.value);
  return { year: read('year'), month: read('month'), day: read('day'),
    hour: read('hour') % 24, minute: read('minute'), second: read('second') };
}

// Calendar arithmetic only. Never pass this date to the native scheduler.
export function businessNow(): Date {
  const { year, month, day } = wallTime();
  return new Date(year, month - 1, day, 12);
}

export function businessInstant(dayKey: string, time: string): Date | null {
  const [year, month, day] = dayKey.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  const target = Date.UTC(year, month - 1, day, hour, minute);
  // Test both offsets around a possible transition. Skip a nonexistent
  // wall time and choose the earlier occurrence of a repeated one.
  let earliest: number | undefined;
  const offsetAt = (timestamp: number) => {
    const w = wallTime(new Date(timestamp));
    return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute) - timestamp;
  };
  const offsets = new Set([offsetAt(target - 86400000), offsetAt(target + 86400000)]);
  for (const offset of offsets) {
    const candidate = target - offset;
    if (offsetAt(candidate) === offset && (earliest === undefined || candidate < earliest)) earliest = candidate;
  }
  return earliest === undefined ? null : new Date(earliest);
}
