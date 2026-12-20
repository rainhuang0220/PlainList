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
    const [year, month, day] = plan.scheduledDate.split('-').map(Number);
    const [hour, minute] = plan.time.split(':').map(Number);
    const at = new Date(year, month - 1, day, hour, minute, 0, 0);
    if (at.getDate() !== day || at.getHours() !== hour || at.getMinutes() !== minute
      || at.getTime() <= now.getTime()) continue;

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
