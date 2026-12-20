import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { effectScope, nextTick, reactive, type EffectScope } from 'vue';
import { getAppDayClock, resetAppDayClockForTests } from '@/shared/clock/localDayClock';
import { usePlansStore } from '@/features/plans/model/usePlansStore';
import { useChecksStore } from '@/features/checks/model/useChecksStore';
import { useReviewsStore } from '@/features/reviews/model/useReviewsStore';
import HabitHeatmapRow from '@/components/calendar/HabitHeatmapRow.vue';
import YearJournal from '@/components/calendar/YearJournal.vue';
import DurationHoursPanel from '@/components/stats/DurationHoursPanel.vue';
import WeeklyReviewPanel from '@/components/reviews/WeeklyReviewPanel.vue';
import WeekSection from './WeekSection.vue';
import TrackerSection from './TrackerSection.vue';
import CalendarSection from './CalendarSection.vue';
import DayReviewOverlay from './DayReviewOverlay.vue';

const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), post: vi.fn() }));
const onRefresh = vi.hoisted(() => vi.fn());
vi.mock('@/features/reviews/model/useReviewRefresh', () => ({ useReviewRefresh: onRefresh }));
vi.mock('@/shared/api/useApi', () => ({ useApi: () => api }));
vi.mock('echarts', () => ({}));
vi.mock('vue', async original => ({
  ...await original<typeof import('vue')>(),
  useSSRContext: () => ({}), onMounted: vi.fn(), onBeforeUnmount: vi.fn(), onUnmounted: vi.fn(),
}));

let scope: EffectScope;
const day = '2026-12-20';
const habit = { id: 1, type: 'habit' as const, name: 'read', time: '10:00', visibleFrom: day, sortOrder: 1 };
const todo = { ...habit, type: 'todo' as const, id: 2, scheduledDate: day };
function setup(view: unknown, props = {}) {
  return scope.run(() => (view as { setup: (props: object, ctx: object) => Record<string, any> })
    .setup(props, { expose() {}, emit() {} }))!;
}
async function advanceTo(date: string) {
  vi.setSystemTime(new Date(date + 'T00:01:00'));
  getAppDayClock().handleForeground();
  await nextTick();
  await nextTick();
}
beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(day + 'T16:00:00'));
  vi.stubGlobal('window', { innerHeight: 750, innerWidth: 400 });
  vi.resetAllMocks();
  api.get.mockResolvedValue({});
  setActivePinia(createPinia());
  scope = effectScope();
  usePlansStore().plans = [habit, todo];
  api.get.mockResolvedValueOnce({ 1: { [day]: { done: true } }, 2: { [day]: { done: true } } });
  await useChecksStore().fetchRange('2026-01-01', day);
  api.get.mockClear();
});
afterEach(() => {
  scope.stop();
  resetAppDayClockForTests();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('actual dashboard sections', () => {
  it('does not fabricate empty check totals or send writes after failing a cold read', async () => {
    useChecksStore().clear();
    const month = setup(TrackerSection), year = setup(CalendarSection), week = setup(WeekSection);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    api.get.mockRejectedValue(new Error('503'));
    await month.loadMonth();
    expect(month.monthStatus.value.state).toBe('failed');
    expect(month.summary.value).toEqual([]);
    expect(month.planPct(habit)).toBe('—');
    await month.toggleCell(habit, month.selectedCell.value);
    await week.loadWeekChecks();
    expect(week.weekStatus.value.hasData).toBe(false);
    await week.loadWeeklyInsight();
    expect(week.insightFailed.value).toBe(true);
    await year.fetchVisibleYear();
    expect(year.yearStatus.value.state).toBe('failed');
    expect(year.dayTitle(11, 20)).not.toContain('0%');
    expect(year.dayScores.value.size).toBe(0);
    year.openDayPopover(11, 20, {});
    expect(year.dayPopover.value.completed).toBeNull();
    year.openActionMenu(habit, 0, 0);
    year.openAddTaskForm();
    expect(year.actionMenu.value.open).toBe(false);
    expect(year.addTaskOpen.value).toBe(false);
    expect(api.put).not.toHaveBeenCalled();
    api.get.mockResolvedValue({ 1: { [day]: { done: true, actualMinutes: 25 } } });
    await year.fetchVisibleYear();
    await nextTick();
    expect(year.dayPopover.value.completed).toBe(1);
    expect(year.canEditDay.value).toBe(true);
    expect(month.summary.value[1].val).toBe('1/2');
    expect(week.weekStatus.value.hasData).toBe(true);
    warn.mockRestore();
  });

  it('keeps a cached month visible but read-only on failure and isolates the next selection', async () => {
    const month = setup(TrackerSection);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    api.get.mockRejectedValueOnce(new Error('503'));
    await month.loadMonth();
    expect(month.summary.value[1].val).toBe('2/2');
    expect(month.monthStatus.value).toMatchObject({ state: 'stale', writable: false });
    await month.toggleCell(habit, month.selectedCell.value);
    expect(api.put).not.toHaveBeenCalled();
    month.prevMonth();
    await vi.advanceTimersByTimeAsync(1);
    expect(month.monthStatus.value.state).toBe('ready');
    expect(useChecksStore().rangeStatus(day, day).state).toBe('stale');
    warn.mockRestore();
  });

  it('suspends offscreen annual calculations, preserving selected month and merge drafts on return', () => {
    const props = reactive({ active: true });
    const year = setup(CalendarSection, props);
    const duration = setup(DurationHoursPanel, reactive({
      scope: 'year', scopeKey: '2026', from: '2026-01-01', to: day, get active() { return props.active; },
    }));
    year.visibleMonth.value = 8;
    duration.mergeLabel.value = 'custom';
    const cached = year.dayScores.value;
    const totals = duration.totals.value;
    expect(cached.get(day).done).toBe(2);
    props.active = false;
    useChecksStore().checks[1][day] = { done: false };
    expect(year.dayScores.value).toBe(cached);
    expect(duration.totals.value).toBe(totals);
    props.active = true;
    expect(year.dayScores.value.get(day).done).toBe(1);
    expect(year.visibleMonth.value).toBe(8);
    expect(duration.mergeLabel.value).toBe('custom');
    expect(duration.totals.value).not.toBe(totals);
  });

  it('updates only the affected calendar date and matching heatmap week', () => {
    const earlier = '2026-12-04';
    const plan = { ...habit, visibleFrom: earlier };
    usePlansStore().plans = [plan];
    const year = setup(CalendarSection);
    const row = setup(HabitHeatmapRow, { habit: plan, weeks: [[earlier], [day]], active: true, today: day });
    const otherDay = year.dayScores.value.get(earlier);
    expect(row.cells.value[1].level.value).toBe('lvl4');
    useChecksStore().checks[1][day] = { done: false };
    expect(year.dayScores.value.get(day).done).toBe(0);
    expect(year.dayScores.value.get(earlier)).toBe(otherDay);
    expect(row.cells.value[1].level.value).toBe('');
  });

  it('updates all date scopes on foreground and keeps a deliberately selected historical month', async () => {
    const week = setup(WeekSection), month = setup(TrackerSection), year = setup(CalendarSection);
    expect(week.durationFrom.value).toBe('2026-12-14');
    await advanceTo('2026-12-21');
    expect(week.durationFrom.value).toBe('2026-12-21');
    expect(month.selectedTaskDateKey.value).toBe('2026-12-21');
    expect(year.dayClass(11, 21)).toContain('today');
    await advanceTo('2027-01-01');
    expect(month.trackerYear.value).toBe(2027);
    expect(month.trackerMonth.value).toBe(0);
    expect(year.year.value).toBe(2027);
    expect(year.visibleMonth.value).toBe(0);
    month.prevMonth();
    year.shiftVisibleMonth(-1);
    await nextTick();
    await advanceTo('2027-02-01');
    expect(month.trackerMonth.value).toBe(11);
    expect(month.trackerYear.value).toBe(2026);
    expect(year.visibleMonth.value).toBe(11);
    expect(year.year.value).toBe(2026);
  });

  it('uses the same ISO week in the header and storage', () => {
    vi.setSystemTime(new Date('2026-01-05T12:00:00'));
    const week = setup(WeekSection);
    expect(week.durationScopeKey.value).toBe('2026-W02');
    expect(Number(week.weekNumber.value)).toBe(2);
  });

  it('counts only actual check-in days, suppresses empty rankings and shows tied best days', () => {
    const plans = usePlansStore();
    const checks = useChecksStore();
    plans.plans = [];
    checks.checks = {};
    const week = setup(WeekSection);
    expect(week.avg.value).toBeNull();
    expect(week.plannedDays.value).toBe(0);
    expect(week.bestDay.value).toBe('');
    plans.plans = [{ ...habit, visibleFrom: '2026-12-14' }];
    expect(week.plannedDays.value).toBe(7);
    expect(week.activeDays.value).toBe(0);
    expect(week.avg.value).toBe(0);
    expect(week.bestDay.value).toBe('');
    checks.checks = { 1: { '2026-12-14': { done: true }, '2026-12-16': { done: true } } };
    expect(week.activeDays.value).toBe(2);
    expect(week.bestDay.value).toBe('星期一、星期三');
    plans.plans.push({ ...todo, scheduledDate: '2026-12-14' });
    expect(week.bestDay.value).toBe('星期三');
    plans.plans.pop();
    for (let d = 14; d <= 20; d++) checks.checks[1]['2026-12-' + d] = { done: true };
    expect(week.activeDays.value).toBe(7);
    expect(week.bestDay.value).toBe('全周并列');
  });

  it('omits invisible and future plans from rankings and monthly check targets', async () => {
    usePlansStore().plans.push({ ...todo, id: 3, scheduledDate: '2026-12-21' });
    const month = setup(TrackerSection);
    const row = month.groups.value[0].items[0];
    expect(month.planPct(row)).toBe('100%');
    expect(month.summary.value[1].val).toBe('2/2');
    await month.toggleCell(row, { year: 2026, month: 11, day: 1 });
    await month.toggleCell(row, { year: 2026, month: 11, day: 21 });
    expect(api.put).not.toHaveBeenCalled();
    const week = setup(WeekSection);
    expect(week.structureLabel.value).toBe('100 / 100');
    expect(week.debtPlan.value.name).toBe('—');
    expect(week.weakSlot.value.detail).toContain('100%');
  });

  it('reuses calendar date totals for the galaxy, omits future tasks and retains task order in the date card', () => {
    usePlansStore().plans = [
      todo, habit, { ...habit, id: 3, visibleFrom: '2026-12-19', stoppedFrom: day },
      { ...todo, id: 4, scheduledDate: '2026-12-21' },
    ];
    const view = setup(CalendarSection);
    expect(view.dayScores.value.get(day)).toEqual({ pct: 100, done: 2, total: 2 });
    expect(view.dayScores.value.get('2026-12-19')).toEqual({ pct: 0, done: 0, total: 1 });
    expect(view.dayScores.value.has('2026-12-21')).toBe(false);
    expect(view.dayClass(11, 21)).toContain('scheduled');
    view.openDayPopover(11, 20, {});
    expect(view.dayPopover.value.tasks.map((task: { id: number }) => task.id)).toEqual([2, 1]);
    const review = setup(DayReviewOverlay, { review: view.dayPopover.value, dayScores: view.dayScores.value });
    expect(review.yearGalaxyData.value[11]).toMatchObject({ totalTasks: 3, completedTasks: 2, completionRate: 67 });
  });

  it.each([
    { nextId: 1, failure: false }, { nextId: 2, failure: true }, { nextId: 2, failure: false },
  ])('does not dismiss a later calendar menu on completion of an old request %o', async ({ nextId, failure }) => {
    const calendar = setup(CalendarSection);
    calendar.openDayPopover(11, 20, {});
    calendar.openActionMenu(todo, 10, 10);
    let release!: () => void;
    api.put.mockImplementationOnce(() => new Promise((resolve, reject) => {
      release = () => failure ? reject(new Error('offline')) : resolve({ done: true });
    }));
    const saving = calendar.onActionToggleDone();
    calendar.closeActionMenu();
    calendar.openActionMenu(nextId === 1 ? habit : todo, 10, 10);
    const reopened = calendar.actionMenu.value;
    release();
    await saving;
    expect(calendar.actionMenu.value).toBe(reopened);
    expect(reopened).toMatchObject({ open: true, task: { id: nextId }, error: '' });
    api.put.mockRejectedValueOnce(new Error('retry')).mockResolvedValueOnce({ done: true, actualMinutes: 125 });
    await calendar.onActionEditMinutes(125);
    expect(reopened.error).toContain('重试');
    expect(calendar.actionMenu.value.open).toBe(true);
    await calendar.onActionEditMinutes(125);
    expect(calendar.actionMenu.value.open).toBe(false);
    expect(api.put).toHaveBeenLastCalledWith('/checks', { planId: nextId, date: day, done: true, actualMinutes: 125 });
  });

  it('ignores a late failure after reopening the same day from the calendar', async () => {
    const calendar = setup(CalendarSection);
    let fail!: (reason: Error) => void;
    vi.spyOn(useReviewsStore(), 'ensureReview')
      .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }))
      .mockResolvedValueOnce(undefined);
    calendar.openDayPopover(11, 20, {});
    calendar.closeDayPopover();
    calendar.openDayPopover(11, 20, {});
    await vi.advanceTimersByTimeAsync(1);
    fail(new Error('offline'));
    await vi.advanceTimersByTimeAsync(1);
    expect(calendar.dayReviewFailed.value).toBe(false);
  });

  it('discards a late read failure after an annual entry is collapsed and reopened', async () => {
    api.post.mockResolvedValue([{ dateKey: day, preview: 'Reading', matches: true, version: 1 }]);
    const journal = setup(YearJournal, { from: '2026-01-01', to: day });
    await vi.advanceTimersByTimeAsync(1);
    let fail!: (reason: Error) => void;
    vi.spyOn(useReviewsStore(), 'ensureReview')
      .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }))
      .mockResolvedValueOnce(undefined);
    journal.selectJournalDate(day);
    await nextTick();
    journal.selectJournalDate(day);
    await nextTick();
    journal.selectJournalDate(day);
    await vi.advanceTimersByTimeAsync(1);
    fail(new Error('offline'));
    await vi.advanceTimersByTimeAsync(1);
    expect(journal.bodyFailed.value).toBe(false);
    expect(journal.bodyLoading.value).toBe(false);
  });

  it('refreshes only the expanded day when returning to a year and removes a cleared selection', async () => {
    const props = reactive({ from: '2026-01-01', to: day, active: true });
    const entry = { dateKey: day, preview: 'Old', matches: true, version: 1 };
    api.post.mockResolvedValueOnce([entry])
      .mockResolvedValueOnce([{ ...entry, preview: 'Other device', version: 2 }])
      .mockResolvedValueOnce([]);
    const read = vi.spyOn(useReviewsStore(), 'ensureReview').mockResolvedValue(undefined);
    const journal = setup(YearJournal, props);
    await vi.advanceTimersByTimeAsync(1);
    expect(read).not.toHaveBeenCalled();
    journal.selectJournalDate(day);
    await vi.advanceTimersByTimeAsync(1);
    props.active = false;
    await nextTick();
    props.active = true;
    await vi.advanceTimersByTimeAsync(1);
    expect(journal.filteredJournalEntries.value[0].preview).toBe('Other device');
    expect(read).toHaveBeenLastCalledWith(day, 2);
    expect(read).toHaveBeenCalledTimes(2);
    props.active = false;
    await nextTick();
    props.active = true;
    await vi.advanceTimersByTimeAsync(1);
    expect(journal.selectedJournalKey.value).toBe('');
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('does not display a body older than the annual preview and reconciles a newer read or clear', async () => {
    const entry = { dateKey: day, preview: 'Index text', matches: true, version: 2 };
    api.post.mockResolvedValue([entry]);
    const read = (content: string, version: number) => ({ entries: { [day]: { content, version } } });
    api.get.mockResolvedValueOnce(read('Stale', 1))
      .mockResolvedValueOnce(read('Recently edited', 3))
      .mockResolvedValueOnce(read('', 4));
    const journal = setup(YearJournal, { from: '2026-01-01', to: day });
    await vi.advanceTimersByTimeAsync(1);
    journal.selectJournalDate(day);
    await vi.advanceTimersByTimeAsync(1);
    expect(journal.bodyFailed.value).toBe(true);
    journal.bodyRetry.value++;
    await vi.advanceTimersByTimeAsync(1);
    expect(journal.bodyFailed.value).toBe(false);
    expect(journal.filteredJournalEntries.value[0].preview).toBe('Recently edited');
    journal.selectJournalDate(day);
    await nextTick();
    journal.selectJournalDate(day);
    await vi.advanceTimersByTimeAsync(1);
    expect(journal.filteredJournalEntries.value).toEqual([]);
    expect(journal.selectedJournalKey.value).toBe('');
    expect(api.get).toHaveBeenCalledTimes(3);
  });

  it('revalidates an open date card and year index on foreground without exposing stale text on failure', async () => {
    const calendar = setup(CalendarSection);
    const props = reactive({ from: '2026-01-01', to: day, active: true });
    api.post.mockResolvedValue([]);
    api.get.mockResolvedValueOnce({ entries: { [day]: { content: 'Old', version: 1 } } })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ entries: { [day]: { content: 'Other device', version: 2 } } });
    setup(YearJournal, props);
    calendar.openDayPopover(11, 20, {});
    await vi.advanceTimersByTimeAsync(1);
    expect(calendar.dayReviewText.value).toBe('Old');
    const resume = () => onRefresh.mock.calls.forEach(([refresh]) => refresh());
    resume();
    expect(calendar.dayReviewText.value).toBe('');
    await vi.advanceTimersByTimeAsync(1);
    expect(calendar.dayReviewFailed.value).toBe(true);
    expect(calendar.dayReviewText.value).toBe('');
    resume();
    await vi.advanceTimersByTimeAsync(1);
    expect(calendar.dayReviewFailed.value).toBe(false);
    expect(calendar.dayReviewText.value).toBe('Other device');
    calendar.closeDayPopover();
    props.active = false;
    resume();
    await vi.advanceTimersByTimeAsync(1);
    expect(api.get).toHaveBeenCalledTimes(3);
    expect(api.post).toHaveBeenCalledTimes(3);
  });

  it('closes a filtered date and ignores a late index for a superseded search', async () => {
    const entry = { dateKey: day, preview: 'Reading', matches: true, version: 1 };
    let resolve!: (value: unknown) => void;
    api.post.mockResolvedValueOnce([entry])
      .mockImplementationOnce(() => new Promise(done => { resolve = done; }))
      .mockResolvedValueOnce([{ ...entry, preview: 'Updated', version: 2 }]);
    api.get.mockResolvedValueOnce({ entries: { [day]: { content: 'Reading', version: 1 } } });
    const journal = setup(YearJournal, { from: '2026-01-01', to: day });
    await vi.advanceTimersByTimeAsync(1);
    journal.selectJournalDate(day);
    await vi.advanceTimersByTimeAsync(1);
    journal.selectQuarter('1');
    await nextTick();
    expect(journal.selectedJournalKey.value).toBe('');
    journal.selectQuarter('all');
    journal.journalQuery.value = 'Reading';
    await vi.advanceTimersByTimeAsync(251);
    journal.journalQuery.value = 'Updated';
    await vi.advanceTimersByTimeAsync(251);
    resolve([entry]);
    await vi.advanceTimersByTimeAsync(1);
    expect(journal.filteredJournalEntries.value[0].preview).toBe('Updated');
    expect(api.get).toHaveBeenCalledTimes(1);
  });

  it('updates an annual preview after save and restore without fetching the year again', async () => {
    api.post.mockResolvedValue([]);
    const journal = setup(YearJournal, { from: '2026-01-01', to: day });
    await vi.advanceTimersByTimeAsync(1);
    expect(api.post).toHaveBeenCalledTimes(1);
    const reviews = useReviewsStore();
    api.put.mockResolvedValueOnce({ ok: true, version: 1 }).mockResolvedValueOnce({ ok: true, version: 2 });
    await reviews.persist(day, 'Saved today', 0);
    await vi.advanceTimersByTimeAsync(1);
    expect(journal.entries.value).toEqual([{ dateKey: day, preview: 'Saved today', matches: true, version: 1 }]);
    await reviews.restore(day, '', 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(journal.entries.value).toEqual([]);
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it('scores a single completed September task as 100% in the galaxy', () => {
    usePlansStore().plans = [{ ...todo, scheduledDate: '2026-09-01' }];
    useChecksStore().checks = { 2: { '2026-09-01': { done: true } } };
    const view = setup(DayReviewOverlay, { review: { dateKey: day, tasks: [] } });
    expect(view.yearGalaxyData.value[8]).toMatchObject({ totalTasks: 1, completedTasks: 1, completionRate: 100 });
  });

  it('does not request future date ranges and blocks future check-ins even on explicit actions', async () => {
    const year = setup(CalendarSection);
    year.year.value++;
    await nextTick();
    await year.fetchVisibleYear();
    expect(api.get).not.toHaveBeenCalled();
    year.openDayPopover(0, 1, {});
    year.openAddTaskForm();
    expect(year.addTaskDone.value).toBe(false);
    year.addTaskName.value = 'plan later';
    year.addTaskDone.value = true;
    api.post.mockResolvedValueOnce({ ...todo, id: 3, scheduledDate: '2027-01-01' });
    await year.submitAddTask();
    expect(api.post.mock.calls[0][1].scheduledDate).toBe('2027-01-01');
    expect(api.put).not.toHaveBeenCalled();
    year.openActionMenu(todo, 0, 0);
    expect(year.actionMenu.value.open).toBe(false);
  });

  it('reports a partial makeup and retries only the check', async () => {
    const year = setup(CalendarSection);
    year.openDayPopover(11, 19, {});
    year.openAddTaskForm();
    year.addTaskName.value = 'did yesterday';
    api.post.mockResolvedValueOnce({ ...todo, id: 3, scheduledDate: '2026-12-19' });
    api.put.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ done: true });
    await year.submitAddTask();
    expect(year.addTaskMessage.value).toContain('已创建');
    expect(year.pendingCompletePlan.value.id).toBe(3);
    await year.confirmCompleteExisting();
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.put).toHaveBeenCalledTimes(2);
    expect(year.addTaskOpen.value).toBe(false);
  });

  it('keeps the original duplicate-task confirmation and rejects impossible times', async () => {
    useChecksStore().checks = {};
    const year = setup(CalendarSection);
    year.openDayPopover(11, 20, {});
    year.openAddTaskForm();
    year.addTaskName.value = todo.name;
    await year.submitAddTask();
    expect(year.addTaskConfirm.value).toBe(true);
    year.cancelAddTask();
    year.openAddTaskForm();
    year.addTaskName.value = 'another';
    year.addTaskTime.value = '25:99';
    await year.submitAddTask();
    expect(year.addTaskMessage.value).toContain('时间');
    expect(api.post).not.toHaveBeenCalled();
    expect(api.put).not.toHaveBeenCalled();
  });

  it('keeps a failed merge editable and reports its eventual success and split', async () => {
    const panel = setup(DurationHoursPanel, { scope: 'month', scopeKey: '2026-12', from: day, to: day });
    api.get.mockResolvedValueOnce({ hiddenPlanIds: [], merges: [], version: 0 });
    api.put.mockRejectedValueOnce(new Error('offline')).mockImplementation(async (_path, body) => ({ ...body, version: body.version + 1 }));
    panel.toggleSelect({ planIds: [1] });
    panel.toggleSelect({ planIds: [2] });
    panel.mergeLabel.value = 'projects';
    await panel.onMerge();
    expect(panel.prefError.value).toContain('重试');
    expect(panel.selectedRows.value).toHaveLength(2);
    expect(panel.mergeLabel.value).toBe('projects');
    await panel.onMerge();
    expect(panel.prefNotice.value).toContain('合并');
    expect(panel.selectedRows.value).toHaveLength(0);
    await panel.onUnmerge(0);
    expect(panel.prefNotice.value).toContain('拆分');
    await panel.onHide(1);
    expect(panel.prefNotice.value).toContain('总时长');
    await panel.onRestore(1);
    expect(panel.prefNotice.value).toContain('恢复');
  });

  it('does not infer first week from an absent result or a previous week that is loading', () => {
    const missing = setup(WeeklyReviewPanel, { result: null });
    expect(missing.previousMissingCopy.value).not.toContain('第一个自然周');
    const loading = setup(WeeklyReviewPanel, { result: { page: { previousWeekState: 'preparing' } } });
    expect(loading.previousMissingCopy.value).toContain('准备');
  });

  it('offers a reload after a failed refresh even when the last preferences are cached', async () => {
    const panel = setup(DurationHoursPanel, { scope: 'week', scopeKey: '2026-W51', from: day, to: day });
    api.get.mockResolvedValueOnce({ hiddenPlanIds: [2], merges: [], version: 1 }).mockRejectedValueOnce(new Error('offline'));
    await panel.ensurePrefs();
    await panel.ensurePrefs();
    expect(panel.loadFailed.value).toBe(true);
    expect(panel.prefError.value).toContain('读取失败');
    expect(panel.prefs.value.hiddenPlanIds).toEqual([2]);
  });

  it('retains a prior update timestamp on a transient weekly refresh failure', async () => {
    const week = setup(WeekSection);
    api.get.mockResolvedValueOnce({ status: 'ready', generatedAt: '2026-12-19T03:00:00Z', content: { summary: 'last' } })
      .mockRejectedValueOnce(new Error('offline'));
    await week.loadAiSummary();
    const timestamp = week.lastUpdated.value;
    expect(timestamp).toBeTruthy();
    await week.loadAiSummary();
    expect(week.aiStatus.value).toBe('error');
    expect(week.lastUpdated.value).toBe(timestamp);
    expect(week.weeklyResult.value.content.summary).toBe('last');
  });

  it('rejects late weekly results on refresh and preserves an explicit error on fetch failure', async () => {
    const week = setup(WeekSection);
    let finish!: (x: unknown) => void;
    vi.spyOn(useReviewsStore(), 'fetchWeeklySummary')
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve as typeof finish; }))
      .mockRejectedValueOnce(new Error('offline'));
    const stale = week.loadAiSummary();
    await week.loadAiSummary();
    finish({ status: 'no_data', notice: 'no_data' });
    await stale;
    expect(week.aiStatus.value).toBe('error');
    expect(week.weeklyResult.value).toBeNull();
    expect(week.aiError.value).toContain('重试');
  });
});
