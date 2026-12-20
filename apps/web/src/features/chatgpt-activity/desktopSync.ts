import type { ChatgptActivityConnectionView, SyncState } from '@plainlist/shared';
import { shallowRef } from 'vue';
import type { useApi } from '@/shared/api/useApi';
import { syncChatgptActivity, type SyncInput, type SyncSummary } from './syncChatgptActivity';

interface DesktopSyncBridge {
  activate(userId: number, token: string): Promise<string>;
  stop(ticket: string): Promise<void>;
  scan: SyncInput['scan'];
  acknowledge: SyncInput['acknowledge'];
  onSyncRequested(ticket: string, listener: (reason: string) => void): () => void;
  chooseDirectory(ticket: string): Promise<{ canceled?: boolean }>;
  setPaused(ticket: string, paused: boolean): Promise<unknown>;
  disable(ticket: string): Promise<unknown>;
  confirmDisconnect?(ticket: string): Promise<void>;
  status(ticket: string): Promise<{
    status: 'enabled' | 'paused' | 'disabled';
    rootName: string | null;
    lastSyncAt: string | null;
    lastResult: SyncSummary | null;
  }>;
}

export function desktopSyncBridge() {
  if (typeof window === 'undefined') return undefined;
  return (window as Window & { plainlistDesktop?: { chatgptLocalSync?: DesktopSyncBridge } })
    .plainlistDesktop?.chatgptLocalSync;
}

// The short-lived ticket links settings controls to the mounted sync agent.
export const syncTicket = shallowRef<string | null>(null);
export const syncState = shallowRef<SyncState>();
export const syncProgress = shallowRef<SyncSummary>();
// Keep a failed control update across panel switches, scoped to the active ticket.
export const controlReportPending = shallowRef(false);

let control: ((ticket: string, state: 'paused' | 'disabled') => Promise<void>) | undefined;
export async function reportDesktopControl(ticket: string, state: 'paused' | 'disabled') {
  if (syncTicket.value !== ticket || !control) return;
  await control(ticket, state);
}

export function startDesktopSync(input: {
  bridge: DesktopSyncBridge;
  userId: number;
  token: string;
  post: ReturnType<typeof useApi>['post'];
  get: ReturnType<typeof useApi>['get'];
  target: EventTarget;
}) {
  const { bridge, userId, token, post, target } = input;
  let closed = false;
  let generation = 0;
  let sequence = 0;
  let enabled = false;
  let transitionId = 0;
  const connectionPath = '/chatgpt-activity/connection';

  async function transition(state: 'enabled' | 'paused' | 'disabled', signal?: AbortSignal) {
    const request = ++transitionId;
    const current = await input.get<ChatgptActivityConnectionView>(connectionPath, signal);
    if (closed || request !== transitionId || signal?.aborted) return;
    // Allocate before posting. An interrupted enable might still reach the
    // server after a pause, even when the GET hasn't observed it yet.
    generation = Math.max(current.generation ?? 0, generation) + 1;
    const result = await post<ChatgptActivityConnectionView>(connectionPath, { syncState: state, generation }, signal);
    if (closed || request !== transitionId || signal?.aborted) return;
    if (result.generation !== undefined && (result.generation !== generation ||
        (state === 'enabled' ? result.status !== 'connected' : result.syncState !== state))) {
      throw new Error('Desktop connection changed');
    }
    enabled = state === 'enabled';
    sequence = 0;
    if (state === 'disabled' && ticket) await bridge.confirmDisconnect?.(ticket);
  }
  async function notifyControl(id: string, state: 'paused' | 'disabled') {
    if (closed || ticket !== id) return;
    let failed = false;
    try { await transition(state); } catch { failed = true; }
    if (!closed && ticket === id && syncState.value === state) controlReportPending.value = failed;
  }
  let paused = false;
  let ticket: string | null = null;
  let controller: AbortController | null = null;
  let pendingReason: string | null = null;
  let unsubscribe: (() => void) | undefined;
  controlReportPending.value = false;
  syncState.value = undefined;
  syncProgress.value = undefined;

  async function run(reason: string) {
    if (closed || paused || !ticket) return;
    if (controller) {
      pendingReason = reason;
      return;
    }
    const task = new AbortController();
    controller = task;
    const { signal } = task;
    syncState.value = 'processing';
    syncProgress.value = undefined;
    let incomplete = false;
    let unavailable = false;
    let pendingDisconnect = false;
    let ordered = enabled;
    let checkpointed = false;
    let finalReportFailed = false;
    let reports = Promise.resolve();
    function report(payload: object, final: boolean) {
      reports = reports.then(async () => {
        if (signal.aborted) return;
        try {
          if (!ordered) throw new Error('Connection transition pending');
          const result = await post<ChatgptActivityConnectionView>(connectionPath,
            { ...payload, generation, sequence: ++sequence }, signal);
          if (result.generation !== undefined && result.generation !== generation) {
            throw new Error('Connection changed');
          }
        } catch {
          if (final && !signal.aborted) finalReportFailed = true;
        }
      });
      return reports;
    }
    try {
      const result = await syncChatgptActivity({
        userScope: ticket,
        reason,
        scan: async (scope, range) => {
          const scan = await bridge.scan(scope, range);
          signal.throwIfAborted();
          pendingDisconnect = Boolean(scan.pendingDisconnect);
          unavailable = scan.status === 'unavailable';
          incomplete = unavailable || Boolean(scan.issues?.length);
          if (!ordered && scan.status !== 'disabled' && scan.status !== 'paused') {
            try {
              await transition('enabled', signal);
              ordered = enabled;
            } catch {
              // Transport issues should not discard durable local checkpoints.
              finalReportFailed = true;
            }
            signal.throwIfAborted();
          }
          return scan;
        },
        acknowledge: async (scope, completed, progress, options) => {
          signal.throwIfAborted();
          const response = await bridge.acknowledge(scope, completed, progress, options);
          signal.throwIfAborted();
          const { bootstrapComplete } = options;
          const final = completed.length === 0;
          checkpointed ||= !final;
          syncProgress.value = progress;
          target.dispatchEvent(new CustomEvent('chatgpt-activity:progress', { detail: { ...progress, bootstrapComplete } }));
          signal.throwIfAborted();
          // Every local checkpoint is durable. Batch the nonessential remote
          // progress updates to avoid a read + two writes per conversation.
          if (!final && progress.processed > 1 && progress.processed % 10 !== 0) return response;
          await report({
            issues: progress.issues,
            syncState: final ? (incomplete ? 'partial' : 'complete') : 'processing',
            checked: progress.checked,
            changed: progress.changed,
            skipped: progress.skipped,
            processed: progress.processed,
            historicalBootstrap: progress.historicalBootstrap,
            bootstrapComplete,
            dateFrom: progress.dateFrom,
            dateTo: progress.dateTo,
          }, final);
          return response;
        },
        postDigest: (digest) => post('/activity/sources/chatgpt-digest', digest, signal),
        reconcile: (payload) => post('/chatgpt-activity/reconcile', payload, signal),
        signal,
      });
      signal.throwIfAborted();
      if (result.status === 'disabled' || result.status === 'paused') {
        syncState.value = result.status;
        if (result.status === 'paused' || pendingDisconnect) await notifyControl(ticket, result.status);
        return;
      }
      if (unavailable && !checkpointed) {
        syncState.value = 'unavailable';
        await report({ syncState: 'unavailable' }, true);
        return;
      }
      syncState.value = incomplete || finalReportFailed ? 'partial' : 'complete';
      target.dispatchEvent(new CustomEvent('chatgpt-activity:synced'));
    } catch {
      if (signal.aborted) return;
      syncState.value = checkpointed ? 'partial' : 'failed';
      await report({ syncState: syncState.value }, true);
      if (!signal.aborted && checkpointed) target.dispatchEvent(new CustomEvent('chatgpt-activity:synced'));
    } finally {
      task.abort();
      controller = null;
      const next = pendingReason;
      pendingReason = null;
      if (!closed && next) void run(next);
    }
  }

  const onManual = () => {
    paused = false;
    controlReportPending.value = false;
    void run('manual');
  };
  const onPause = () => {
    paused = true;
    enabled = false;
    transitionId++;
    pendingReason = null;
    controller?.abort();
  };
  const release = (id: string) => void bridge.stop(id).catch(() => {});

  // Allow all fields of setAuth to settle before spending a verified session.
  void Promise.resolve().then(async () => {
    if (closed) return;
    const id = await bridge.activate(userId, token);
    if (closed) return release(id);
    ticket = id;
    unsubscribe = bridge.onSyncRequested(id, (reason) => void run(reason));
    target.addEventListener('chatgpt-activity:check-now', onManual);
    target.addEventListener('chatgpt-activity:pause', onPause);
    control = notifyControl;
    syncTicket.value = id;
    void run('startup');
  }).catch(() => {
    if (!closed) syncState.value = 'failed';
  });

  return () => {
    closed = true;
    onPause();
    unsubscribe?.();
    target.removeEventListener('chatgpt-activity:check-now', onManual);
    target.removeEventListener('chatgpt-activity:pause', onPause);
    if (syncTicket.value === ticket) {
      controlReportPending.value = false;
      if (control === notifyControl) control = undefined;
      syncTicket.value = null;
      syncState.value = undefined;
      syncProgress.value = undefined;
    }
    if (ticket) release(ticket);
  };
}
