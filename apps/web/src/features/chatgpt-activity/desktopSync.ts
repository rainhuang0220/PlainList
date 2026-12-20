import type { SyncState } from '@plainlist/shared';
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

export function startDesktopSync(input: {
  bridge: DesktopSyncBridge;
  userId: number;
  token: string;
  post: ReturnType<typeof useApi>['post'];
  target: EventTarget;
}) {
  const { bridge, userId, token, post, target } = input;
  let closed = false;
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
    let checkpointed = false;
    let finalReportFailed = false;
    let reports = Promise.resolve();
    function report(payload: object, final: boolean) {
      reports = reports.then(async () => {
        if (signal.aborted) return;
        try {
          await post('/chatgpt-activity/connection', payload, signal);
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
          incomplete = scan.status === 'unavailable';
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
        return;
      }
      if (incomplete && !checkpointed) {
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
      syncTicket.value = null;
      syncState.value = undefined;
      syncProgress.value = undefined;
    }
    if (ticket) release(ticket);
  };
}
