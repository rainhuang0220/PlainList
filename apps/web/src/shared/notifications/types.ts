export interface ReminderPlanLike {
  id: number;
  type: 'habit' | 'todo';
  name: string;
  done?: boolean;
  time: string; // HH:MM
  scheduledDate?: string | null; // YYYY-MM-DD
}

export interface ReminderScheduleItem {
  /** Stable id for Capacitor notification id (must fit JS number / int32 safely) */
  id: number;
  planId: number;
  title: string;
  body: string;
  at: Date;
}

export type PermissionResult = 'granted' | 'denied' | 'prompt' | 'timeout' | 'error';

export interface NotificationScheduler {
  checkPermission(): Promise<PermissionResult>;
  requestPermission(onLateResult: (result: PermissionResult) => void): Promise<PermissionResult>;
  syncFromPlans(plans: ReminderPlanLike[], userId: number): Promise<void>;
  clearAll(userId: number): Promise<void>;
}
