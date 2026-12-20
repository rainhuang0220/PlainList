import { addCalendarDays, toDateKey } from '../date';
import type { ChecksByPlan, PlanRecord } from '../types';
import { isPlanVisibleOnDate } from './visibility';

export function visiblePlansOnDate(
  plans: PlanRecord[],
  dateKey: string,
): PlanRecord[] {
  return plans.filter((plan) => isPlanVisibleOnDate(plan, dateKey));
}

export function completionPctForDate(
  plans: PlanRecord[],
  checks: ChecksByPlan,
  dateKey: string,
): { pct: number; done: number; total: number } | null {
  const visible = visiblePlansOnDate(plans, dateKey);
  if (!visible.length) {
    return null;
  }

  const done = visible.filter((plan) => Boolean(checks[String(plan.id)]?.[dateKey]?.done)).length;
  return {
    pct: Math.round((done / visible.length) * 100),
    done,
    total: visible.length,
  };
}

interface Counts {
  total: number;
  done: number;
}

export function progressPct(rows: Counts[]): number | null {
  let total = 0;
  let done = 0;
  for (const row of rows) {
    total += row.total;
    done += row.done;
  }
  return total ? Math.round(done * 100 / total) : null;
}

/** Each due plan/date contributes exactly once. Omit plans with no due dates. */
export function periodProgress(plans: PlanRecord[], checks: ChecksByPlan, dates: string[], today: string) {
  const byId = new Map<number, Counts & { plan: PlanRecord }>();
  let total = 0;
  let done = 0;
  let perfectDays = 0;
  for (const date of dates) {
    if (date > today) continue;
    let dayTotal = 0;
    let dayDone = 0;
    for (const plan of plans) {
      if (!isPlanVisibleOnDate(plan, date)) continue;
      let row = byId.get(plan.id);
      if (!row) {
        row = { plan, done: 0, total: 0 };
        byId.set(plan.id, row);
      }
      row.total++;
      dayTotal++;
      if (checks[plan.id]?.[date]?.done) {
        row.done++;
        dayDone++;
      }
    }
    total += dayTotal;
    done += dayDone;
    if (dayTotal && dayDone === dayTotal) perfectDays++;
  }
  const scores = [...byId.values()].map(row => ({ ...row, pct: Math.round(row.done * 100 / row.total) }));
  return { total, done, perfectDays, scores };
}

/** Partition this calendar year at local Mondays, retaining both partial weeks. */
export function calendarWeeks(year: number): string[][] {
  const weeks: string[][] = [];
  for (let day = new Date(year, 0, 1); day.getFullYear() === year; day = addCalendarDays(day, 1)) {
    if (!weeks.length || day.getDay() === 1) weeks.push([]);
    weeks[weeks.length - 1].push(toDateKey(day));
  }
  return weeks;
}
