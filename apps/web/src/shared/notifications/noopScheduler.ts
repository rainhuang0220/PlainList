import type { NotificationScheduler, ReminderPlanLike } from './types';

export const noopScheduler: NotificationScheduler = {
  async checkPermission() {
    return 'error';
  },
  async requestPermission() {
    return 'error';
  },
  async syncFromPlans(_plans: ReminderPlanLike[]) {},
  async clearAll() {},
};
