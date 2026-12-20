import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { effectScope } from 'vue';
import { toDateKey } from '@plainlist/shared';
import { useAiIntakeStore } from '@/features/ai-intake/model/useAiIntakeStore';
import { useChecksStore } from '@/features/checks/model/useChecksStore';
import { usePlansStore } from '@/features/plans/model/usePlansStore';
import PlansSection from './PlansSection.vue';
import AiIntakeDock from './AiIntakeDock.vue';

const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), post: vi.fn(), patch: vi.fn(), del: vi.fn() }));
vi.mock('@/shared/api/useApi', () => ({ useApi: () => api }));
vi.mock('@/features/auth/model/useAuthStore', () => ({
  useAuthStore: () => ({ userId: 3, sessionVersion: 1, currentUser: 'test-user', isLoggedIn: true }),
}));
vi.mock('@/shared/notifications', () => ({
  getNotificationScheduler: () => ({ syncFromPlans: async () => {}, clearAll: async () => {} }),
}));
vi.mock('echarts', () => ({}));
vi.mock('vue', async (original) => ({
  ...await original<typeof import('vue')>(),
  useSSRContext: () => ({}), onMounted: vi.fn(), onUnmounted: vi.fn(),
}));

const confirm = vi.fn();
const day = toDateKey(new Date());
const task = { id: 1, name: '实验', type: 'todo' as const, time: '09:00', scheduledDate: day, sortOrder: 0 };
type Section = {
  newName: { value: string };
  newType: { value: string };
  newTime: { value: string };
  editTime: { value: string };
  editType: { value: string };
  typeLocked: { value: boolean };
  editError: { value: string };
  editingId: { value: number | null };
  moveToTrash(plan: typeof task): Promise<void>;
  toggleCheck(plan: typeof task, retry?: boolean): Promise<void>;
  checkErrors: {value: Record<number, string>};
  startEdit(plan: typeof task): void;
  saveEdit(): Promise<void>;
  submitPlan(): Promise<void>;
  commitAll(): Promise<void>;
};

let scope: ReturnType<typeof effectScope>;
function setup(component: unknown): Section {
  const target = component as { setup: (props: object, ctx: object) => Section };
  return scope.run(() => target.setup({}, { expose() {} }))!;
}

beforeEach(async () => {
  vi.resetAllMocks();
  scope = effectScope();
  vi.stubGlobal('window', { confirm });
  setActivePinia(createPinia());
  usePlansStore().plans = [task, { ...task, id: 2, name: '已完成的任务' }];
  api.get.mockResolvedValueOnce({ '2': { [day]: { done: true, actualMinutes: 60 } } });
  await useChecksStore().fetchRange(day, day);
  api.get.mockClear();
});
afterEach(() => { scope.stop(); vi.unstubAllGlobals(); });

describe('plan confirmation dialogs', () => {
  it('confirms the server count before moving a plan to trash and aborts on cancel', async () => {
    const form = setup(PlansSection);
    api.get.mockResolvedValue({ ...task, checkedDays: 17 });
    confirm.mockReturnValueOnce(false).mockReturnValueOnce(true);
    await form.moveToTrash(task);
    expect(api.get).toHaveBeenCalledWith('/plans/1/impact');
    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/17.*30/));
    expect(api.del).not.toHaveBeenCalled();
    await form.moveToTrash(task);
    expect(api.del).toHaveBeenCalledWith('/plans/1?checkedDays=17');
  });

  it('surfaces a failed check and allows retry after rollback', async () => {
    const form = setup(PlansSection);
    api.put.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({done: true});
    await form.toggleCheck(task);
    expect(form.checkErrors.value[task.id]).toBeTruthy();
    expect(useChecksStore().isChecked(task.id, day)).toBe(false);
    await form.toggleCheck(task);
    expect(form.checkErrors.value[task.id]).toBeFalsy();
    expect(useChecksStore().isChecked(task.id, day)).toBe(true);
  });

  it('retries the last intent when both checking and undo fail', async () => {
    const form = setup(PlansSection);
    api.put.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ done: false });
    await Promise.all([form.toggleCheck(task), form.toggleCheck(task)]);
    expect(form.checkErrors.value[task.id]).toBeTruthy();
    await form.toggleCheck(task, true);
    expect(api.put).toHaveBeenLastCalledWith('/checks', { planId: task.id, date: day, done: false });
  });

  it('leaves the form intact after cancellation, then allows an independent same-name task', async () => {
    const form = setup(PlansSection);
    form.newName.value = task.name;
    form.newType.value = 'todo';
    form.newTime.value = '18:00';
    confirm.mockReturnValueOnce(false).mockReturnValueOnce(true);
    await form.submitPlan();
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('分别打卡'));
    expect(api.post).not.toHaveBeenCalled();
    expect(form.newName.value).toBe(task.name);
    api.post.mockResolvedValueOnce({ ...task, time: '18:00', id: 3 });
    await form.submitPlan();
    expect(usePlansStore().plans.map(p => p.id)).toEqual([1, 2, 3]);
    expect(api.del).not.toHaveBeenCalled();
  });

  it('keeps the selected record open after an invalid edit or transport error, then saves only that id', async () => {
    const form = setup(PlansSection);
    form.startEdit(task);
    form.editTime.value = '25:10';
    await form.saveEdit();
    expect(api.patch).not.toHaveBeenCalled();
    expect(form.editError.value).toBeTruthy();
    form.editTime.value = '18:00';
    api.patch.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ ...task, time: '18:00' });
    await form.saveEdit();
    expect(form.editingId.value).toBe(task.id);
    expect(form.editError.value).toBe('offline');
    await form.saveEdit();
    expect(api.patch).toHaveBeenLastCalledWith('/plans/1', expect.objectContaining({ time: '18:00' }));
    expect(form.editingId.value).toBeNull();
    expect(usePlansStore().plans.find(p => p.id === 1)?.time).toBe('18:00');
  });

  it('shows the account, date, exact deletion list, new and protected counts before irreversible changes', async () => {
    const dock = setup(AiIntakeDock);
    api.post.mockResolvedValueOnce({
      items: [{ name: '散步', time: '17:00', type: 'todo' }],
      directives: { clearTodayTodos: true, matchedText: '清空今日任务' },
    });
    const intake = useAiIntakeStore();
    await intake.parse('清空今日任务，再加散步', day);
    intake.setClearTodos(true);
    confirm.mockReturnValue(false);
    await dock.commitAll();
    const [message] = confirm.mock.calls[0];
    for (const fragment of ['test-user', day, '1 项未完成任务', '1 条新计划', '1 项已完成任务', '无法恢复', '09:00  实验']) {
      expect(message).toContain(fragment);
    }
    expect(message).not.toMatch(/\{[^}]*\}|已完成的任务/);
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.del).not.toHaveBeenCalled();
  });
});

describe('manual plans and checks', () => {
  it('protects history reported by the server and check-ins made after the last plans read', async () => {
    const form = setup(PlansSection);
    usePlansStore().plans[0].checkedDays = 3;
    for (const plan of usePlansStore().plans) {
      form.startEdit(plan as typeof task);
      expect(form.typeLocked.value).toBe(true);
      form.editType.value = 'habit';
      await form.saveEdit();
      expect(form.editingId.value).toBe(plan.id);
      expect(form.editError.value).toContain('历史统计');
    }
    expect(api.patch).not.toHaveBeenCalled();
    expect(useChecksStore().getActualMinutes(2, day)).toBe(60);
  });

  it('keeps a duration visible and validates both preset prefixes and long values', async () => {
    const { default: Duration } = await import('@/components/plans/DurationMinutesField.vue');
    const props = { modelValue: null as number | null };
    const form = (Duration as any).setup(props, {
      expose() {},
      emit: (_event: string, minutes: number | null) => { props.modelValue = minutes; },
    });
    for (const typed of ['15', '150', '300', '1440', '1441', '0', '12.5', '']) {
      form.onCustomInput({ target: { value: typed } });
      expect(form.customDisplay.value).toBe(typed);
      expect(form.invalid.value).toBe(['1441', '0', '12.5'].includes(typed));
    }
    expect(props.modelValue).toBeNull();
  });

  it('blocks invalid durations before saving and does not double-submit while pending', async () => {
    const form = setup(PlansSection) as Section & { newDurationMinutes: {value:number}; saveError: {value:string} };
    form.newName.value = '写作';
    form.newDurationMinutes.value = 1441;
    await form.submitPlan();
    expect(api.post).not.toHaveBeenCalled();
    expect(form.saveError.value).toBeTruthy();
    form.newDurationMinutes.value = 150;
    api.post.mockResolvedValueOnce({ ...task, id: 4 });
    await Promise.all([form.submitPlan(), form.submitPlan()]);
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith('/plans', expect.objectContaining({ durationMinutes: 150, time: '09:00' }));
    form.startEdit(task);
    api.patch.mockResolvedValueOnce(task);
    await Promise.all([form.saveEdit(), form.saveEdit()]);
    expect(api.patch).toHaveBeenCalledTimes(1);
  });
});
