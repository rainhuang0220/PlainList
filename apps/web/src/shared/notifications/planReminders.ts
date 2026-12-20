import { businessInstant } from '../clock/businessTime';
import { timeSchema, dateKeySchema } from '@plainlist/shared';
import type { ReminderPlanLike, ReminderScheduleItem } from './types';

const NOTIFICATION_ID_OFFSET = 100_000;

export function buildReminderSchedules(
  plans: ReminderPlanLike[],
  now: Date = new Date(),
): ReminderScheduleItem[] {
  const items: ReminderScheduleItem[] = [];

  for (const plan of plans) {
    if (plan.type !== 'todo' || plan.done || !plan.scheduledDate
      || !dateKeySchema.safeParse(plan.scheduledDate).success || !timeSchema.safeParse(plan.time).success
      || !Number.isSafeInteger(plan.id) || plan.id <= 0 || plan.id > 2147483647 - NOTIFICATION_ID_OFFSET) continue;
    const at = businessInstant(plan.scheduledDate, plan.time);
    if (!at || at.getTime() <= now.getTime()) continue;

    items.push({
      id: NOTIFICATION_ID_OFFSET + plan.id,
      planId: plan.id,
      title: 'PlainList',
      body: plan.name,
      at,
    });
  }

  return items;
}
