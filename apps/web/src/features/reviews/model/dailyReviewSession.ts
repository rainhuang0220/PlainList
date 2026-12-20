import { toDateKey } from '@plainlist/shared';
import { createReviewSaveCoordinator } from './reviewSaveCoordinator';

export type ReviewEntry = { content: string; version: number };
export type DailyReviewSessionDeps = {
  now: () => Date;
  persist: (dateKey: string, content: string, version: number) => Promise<ReviewEntry>;
  load: (dateKey: string) => Promise<ReviewEntry>;
  debounceMs?: number;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
};

/** The version belongs to the text the user edited, never to the latest
 * calendar cache. A draft without a base, or in conflict, cannot be flushed. */
export function createDailyReviewSession(deps: DailyReviewSessionDeps) {
  const bases = new Map<string, ReviewEntry>();
  const conflicts = new Map<string, ReviewEntry>();
  const reloadNeeded = new Set<string>();
  const listeners = new Set<() => void>();
  let currentDate = toDateKey(deps.now());
  let editingDate = currentDate;
  let text = '';
  let revision = 0;
  let loadStatus: 'loading' | 'ready' | 'error' = 'loading';
  let disposed = false;
  let composing = false;
  let deferred: ReviewEntry | undefined;

  function notify() {
    listeners.forEach(listener => listener());
  }

  const save = createReviewSaveCoordinator({
    ...deps,
    async persist(day, content) {
      const base = bases.get(day);
      if (!base || conflicts.has(day) || reloadNeeded.has(day)) throw new Error('Missing diary base');
      try {
        const written = await deps.persist(day, content, base.version);
        bases.set(day, written);
      } catch (error) {
        if ((error as { status?: number })?.status === 409 && !disposed) {
          save.pause(day);
          reloadNeeded.add(day);
          try {
            const remote = await deps.load(day);
            conflicts.set(day, remote);
            reloadNeeded.delete(day);
          } catch {
            // Do not retry the write when reloading the conflicting copy fails.
          }
        }
        throw error;
      }
    },
  });

  function attach(day: string, entry: ReviewEntry) {
    revision++;
    currentDate = toDateKey(deps.now());
    editingDate = day;
    text = entry.content;
    save.reset(day);
    bases.set(day, entry);
    loadStatus = 'ready';
    notify();
  }

  function reconcile(day: string, remote: ReviewEntry) {
    const local = save.unsaved()[day];
    const base = bases.get(day);
    if (base && remote.version < base.version) return;
    reloadNeeded.delete(day);
    if (local !== undefined && local !== remote.content &&
        (base ? base.version !== remote.version : remote.version > 0)) {
      conflicts.set(day, remote);
      save.pause(day);
    } else {
      conflicts.delete(day);
      bases.set(day, remote);
      if (local === undefined || local === remote.content) save.reset(day);
      else save.resume(day);
    }
    if (day === currentDate) {
      editingDate = day;
      text = local ?? remote.content;
      loadStatus = 'ready';
    }
    notify();
  }

  function noteInput(content: string) {
    if (disposed || composing || editingDate !== currentDate || loadStatus === 'error' || text === content) return;
    text = content;
    if (!bases.has(editingDate) || conflicts.has(editingDate) || reloadNeeded.has(editingDate)) {
      save.pause(editingDate);
    }
    save.schedule(editingDate, content);
    notify();
  }

  async function loadCurrent() {
    const next = toDateKey(deps.now());
    const request = ++revision;
    currentDate = next;
    loadStatus = 'loading';
    notify();
    if (editingDate !== next) {
      await save.flush(editingDate);
      if (request !== revision) return;
    }
    try {
      const entry = await deps.load(next);
      if (request !== revision || next !== toDateKey(deps.now())) return;
      if (composing) deferred = entry;
      else reconcile(next, entry);
    } catch {
      if (request !== revision) return;
      // The failed load can unmount the textarea before compositionend.
      // Keep committed drafts paused for the next successful read.
      composing = false;
      deferred = undefined;
      loadStatus = 'error';
      notify();
    }
  }

  // Calendar reads can refresh an idle editor, but never advance the base
  // underneath a pending draft or an IME candidate.
  function acceptConfirmed(day: string, entry: ReviewEntry) {
    if (disposed || composing || day !== editingDate || loadStatus !== 'ready' || save.isDirty(day)) return;
    if (entry.version > (bases.get(day)?.version ?? -1)) attach(day, entry);
  }

  // Foreground reads never change the version of a dirty or in-flight edit.
  async function refresh() {
    if (currentDate !== toDateKey(deps.now())) return applyNow();
    if (disposed || composing || loadStatus !== 'ready' || save.isDirty(editingDate)) return;
    const request = ++revision;
    const day = editingDate;
    try {
      const entry = await deps.load(day);
      if (request !== revision || composing || save.isDirty(day) || day !== toDateKey(deps.now())) return;
      acceptConfirmed(day, entry);
    } catch {
      // Keep the previously confirmed version. CAS still protects edits offline.
    }
  }

  function startComposition() {
    if (editingDate !== currentDate || disposed || composing) return;
    composing = true;
    save.pause(editingDate);
    notify();
  }

  function endComposition(content: string) {
    if (!composing) return;
    composing = false;
    const remote = deferred;
    deferred = undefined;
    noteInput(content);
    if (remote) reconcile(editingDate, remote);
    else if (bases.has(editingDate) && !conflicts.has(editingDate) && !reloadNeeded.has(editingDate)) {
      save.resume(editingDate);
    }
    notify();
  }

  async function applyNow() {
    if (editingDate !== toDateKey(deps.now()) || loadStatus === 'error' || currentDate !== editingDate) {
      if (composing) endComposition(text);
      await loadCurrent();
    } else {
      await save.flush(editingDate);
      notify();
    }
  }

  function failedDrafts() {
    return Object.fromEntries(Object.entries(save.unsaved()).filter(([day]) =>
      day !== currentDate && !conflicts.has(day)));
  }

  async function retry(day: string) {
    if (conflicts.has(day)) return false;
    if (reloadNeeded.has(day) || !bases.has(day)) {
      try {
        const remote = await deps.load(day);
        if (disposed) return false;
        reconcile(day, remote);
      } catch { return false; }
    }
    return save.flush(day);
  }

  async function resolveConflict(day: string, choice: 'local' | 'server', version: number) {
    const remote = conflicts.get(day);
    if (!remote || remote.version !== version || disposed || composing) return;
    conflicts.delete(day);
    bases.set(day, remote);
    if (choice === 'server') {
      save.reset(day);
      if (day === editingDate) text = remote.content;
    } else {
      save.resume(day);
      await save.flush(day);
    }
    notify();
  }

  function onChange(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function dispose() {
    revision++;
    disposed = true;
    listeners.clear();
    save.dispose();
  }

  return {
    getCurrentDate: () => currentDate,
    getEditingDate: () => editingDate,
    getText: () => text,
    isComposing: () => composing,
    getStatus: () => reloadNeeded.has(editingDate) ? 'error' : save.status(editingDate),
    getLoadStatus: () => loadStatus,
    isDirty: () => save.isDirty(editingDate),
    conflicts: () => Object.fromEntries(conflicts),
    attach, acceptConfirmed, noteInput, startComposition, endComposition, refresh, applyNow, loadCurrent,
    failedDrafts, resolveConflict, retry,
    flush: () => save.flush(editingDate),
    flushAll: () => save.flushAll(),
    unsaved: save.unsaved,
    onChange, onStatus: save.onStatus, dispose,
  };
}
