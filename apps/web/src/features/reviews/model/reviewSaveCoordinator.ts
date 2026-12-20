export const REVIEW_AUTOSAVE_MS = 350;

export type ReviewSaveStatus = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';

export type ReviewSaveCoordinatorDeps = {
  persist: (dateKey: string, content: string) => Promise<void>;
  debounceMs?: number;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
};

type DateSlot = {
  pending: string | undefined;
  active?: string;
  paused?: boolean;
  run: Promise<void> | null;
  timer: ReturnType<typeof setTimeout> | null;
  status: ReviewSaveStatus;
};

/**
 * Per-date diary persist queue.
 * persistTargetDate is the dateKey passed into schedule()/flush() — never today().
 */
export function createReviewSaveCoordinator(deps: ReviewSaveCoordinatorDeps) {
  const debounceMs = deps.debounceMs ?? REVIEW_AUTOSAVE_MS;
  const setTimeoutFn = deps.setTimeoutFn ?? setTimeout;
  const clearTimeoutFn = deps.clearTimeoutFn ?? clearTimeout;
  const slots = new Map<string, DateSlot>();
  const listeners = new Set<(dateKey: string, status: ReviewSaveStatus) => void>();

  function ensure(dateKey: string): DateSlot {
    let slot = slots.get(dateKey);
    if (!slot) {
      slot = { pending: undefined, run: null, timer: null, status: 'idle' };
      slots.set(dateKey, slot);
    }
    return slot;
  }

  function emit(dateKey: string, status: ReviewSaveStatus) {
    ensure(dateKey).status = status;
    listeners.forEach((listener) => listener(dateKey, status));
  }

  function clearTimer(slot: DateSlot) {
    if (slot.timer !== null) {
      clearTimeoutFn(slot.timer);
      slot.timer = null;
    }
  }

  async function drain(dateKey: string): Promise<void> {
    const slot = ensure(dateKey);
    clearTimer(slot);

    while (slot.run) {
      try {
        await slot.run;
      } catch {
        // Previous attempt already recorded error + dirty. Continue if still pending.
      }
    }

    if (slot.paused || slot.pending === undefined) {
      return;
    }

    const run = (async () => {
      while (slot.pending !== undefined && !slot.paused) {
        const content = slot.pending;
        slot.pending = undefined;
        slot.active = content;
        emit(dateKey, 'saving');
        try {
          await deps.persist(dateKey, content);
        } catch {
          if (slot.pending === undefined) {
            slot.pending = content;
          }
          emit(dateKey, 'error');
          return;
        } finally {
          slot.active = undefined;
        }
      }
      if (slot.pending === undefined) emit(dateKey, 'saved');
    })();

    slot.run = run;
    try {
      await run;
    } finally {
      if (slot.run === run) {
        slot.run = null;
      }
    }
  }

  function schedule(dateKey: string, content: string) {
    const slot = ensure(dateKey);
    slot.pending = content;
    emit(dateKey, 'dirty');
    clearTimer(slot);
    if (slot.paused) return;
    slot.timer = setTimeoutFn(() => {
      slot.timer = null;
      void drain(dateKey);
    }, debounceMs);
  }

  // Paused drafts remain recoverable even if Android backgrounds the app or
  // logout calls flushAll. Only the editor can approve the next base version.
  function pause(dateKey: string) {
    const slot = ensure(dateKey);
    clearTimer(slot);
    slot.paused = true;
  }

  function resume(dateKey: string) {
    const slot = ensure(dateKey);
    slot.paused = false;
    if (slot.pending !== undefined) schedule(dateKey, slot.pending);
  }

  function reset(dateKey: string) {
    const slot = ensure(dateKey);
    if (slot.active !== undefined) throw new Error('Cannot replace an in-flight diary');
    clearTimer(slot);
    slot.pending = undefined;
    slot.paused = false;
    emit(dateKey, 'idle');
  }

  async function flush(dateKey: string): Promise<boolean> {
    try {
      await drain(dateKey);
      return ensure(dateKey).pending === undefined && ensure(dateKey).status !== 'error';
    } catch {
      return false;
    }
  }

  async function flushAll(): Promise<void> {
    await Promise.all([...slots.keys()].map(flush));
  }

  function unsaved() {
    const result: Record<string, string> = {};
    for (const [date, slot] of slots) {
      const text = slot.pending ?? slot.active;
      if (text !== undefined) result[date] = text;
    }
    return result;
  }

  function isDirty(dateKey: string): boolean {
    const slot = slots.get(dateKey);
    if (!slot) {
      return false;
    }
    return slot.pending !== undefined || slot.active !== undefined || slot.status === 'error';
  }

  function status(dateKey: string): ReviewSaveStatus {
    return slots.get(dateKey)?.status ?? 'idle';
  }

  function onStatus(listener: (dateKey: string, status: ReviewSaveStatus) => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function dispose() {
    slots.forEach((slot) => clearTimer(slot));
    listeners.clear();
  }

  return {
    schedule,
    pause,
    resume,
    reset,
    flush,
    flushAll,
    unsaved,
    isDirty,
    status,
    onStatus,
    dispose,
  };
}
