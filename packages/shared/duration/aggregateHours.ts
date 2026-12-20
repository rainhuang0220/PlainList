import { isPlanVisibleOnDate } from '../plans/visibility';
import { dateKeySchema } from '../schemas/plans';
import type { ChecksByPlan, DurationChartPrefs, PlanRecord } from '../types';
import { effectiveMinutes } from './effectiveMinutes';

export interface HourRow {
  label: string;
  planIds: number[];
  hours: number;
}

export interface HabitCountRow {
  planId: number;
  name: string;
  count: number;
}

export interface AggregateDurationStatsInput {
  plans: PlanRecord[];
  checks: ChecksByPlan;
  from: string;
  to: string;
  prefs: DurationChartPrefs;
}

export interface AggregateDurationStatsResult {
  hourRows: HourRow[];
  habitCounts: HabitCountRow[];
  totalHours: number;
}

export interface DurationTotals {
  plans: PlanRecord[];
  minutesByPlanId: ReadonlyMap<number, number>;
  habitCounts: HabitCountRow[];
}

function minutesToHours(minutes: number): number {
  return Math.round((minutes / 60) * 10) / 10;
}

export function aggregateDurationStats(input: AggregateDurationStatsInput): AggregateDurationStatsResult {
  return applyDurationPrefs(collectDurationTotals(input), input.prefs);
}

// The hours chart and habit counts share one pass over the existing check keys.
// A preference change only reshapes the chart, without reading checks again.
export function collectDurationTotals({
  plans,
  checks,
  from,
  to,
}: Omit<AggregateDurationStatsInput, 'prefs'>): DurationTotals {
  const minutesByPlanId = new Map<number, number>();
  const habitCounts: HabitCountRow[] = [];
  const validDays = new Set<string>();

  for (const plan of plans) {
    const byDay = checks[String(plan.id)];
    if (!byDay) continue;
    let habitDoneDays = 0;
    let minutes = 0;
    // Check records have only date keys. Listing their names avoids asking a
    // reactive proxy for the property descriptor of every day in a dense year.
    for (const dateKey of Object.getOwnPropertyNames(byDay)) {
      if (dateKey < from || dateKey > to || !isPlanVisibleOnDate(plan, dateKey)) continue;
      const cell = byDay[dateKey];
      if (!cell?.done) continue;
      // Don't count a corrupt cached date which the old calendar walk would skip.
      if (!validDays.has(dateKey)) {
        if (!dateKeySchema.safeParse(dateKey).success) continue;
        validDays.add(dateKey);
      }
      if (plan.type === 'habit') habitDoneDays += 1;
      minutes += effectiveMinutes(plan, cell) ?? 0;
    }
    if (minutes > 0) minutesByPlanId.set(plan.id, minutes);
    if (habitDoneDays > 0) {
      habitCounts.push({ planId: plan.id, name: plan.name, count: habitDoneDays });
    }
  }
  habitCounts.sort((left, right) => right.count - left.count);
  return { plans, minutesByPlanId, habitCounts };
}

export function applyDurationPrefs(
  totals: DurationTotals,
  prefs: DurationChartPrefs,
): AggregateDurationStatsResult {
  const { plans, minutesByPlanId } = totals;
  const hidden = new Set(prefs.hiddenPlanIds);
  const habitCounts = totals.habitCounts.filter(row => !hidden.has(row.planId));
  const hourRows: HourRow[] = [];
  const includedPlanIds = new Set<number>();

  for (const merge of prefs.merges) {
    const visiblePlanIds = merge.planIds.filter((planId) => !hidden.has(planId));
    if (visiblePlanIds.length === 0) {
      continue;
    }

    let mergeMinutes = 0;
    for (const planId of visiblePlanIds) {
      mergeMinutes += minutesByPlanId.get(planId) ?? 0;
      includedPlanIds.add(planId);
    }

    if (mergeMinutes > 0) {
      hourRows.push({
        label: merge.label,
        planIds: visiblePlanIds,
        hours: minutesToHours(mergeMinutes),
      });
    }
  }

  for (const plan of plans) {
    if (hidden.has(plan.id) || includedPlanIds.has(plan.id)) {
      continue;
    }

    const minutes = minutesByPlanId.get(plan.id) ?? 0;
    if (minutes > 0) {
      hourRows.push({
        label: plan.name,
        planIds: [plan.id],
        hours: minutesToHours(minutes),
      });
    }
  }

  hourRows.sort((left, right) => right.hours - left.hours);

  let totalMinutes = 0;
  for (const planId of new Set(hourRows.flatMap((row) => row.planIds))) {
    totalMinutes += minutesByPlanId.get(planId) ?? 0;
  }
  const totalHours = minutesToHours(totalMinutes);

  return { hourRows, habitCounts, totalHours };
}
