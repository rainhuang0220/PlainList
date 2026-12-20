export interface SyncSummary {
  checked: number;
  changed: number;
  skipped: number;
  historicalBootstrap: boolean;
  activities: number;
  processed: number;
  journalDays: number;
  dateFrom: string | null;
  dateTo: string | null;
}

interface SyncScan {
  status: 'enabled' | 'paused' | 'disabled' | 'unavailable';
  scanId?: string;
  checked: number;
  changed: number;
  skipped: number;
  bootstrap?: boolean;
  digests: Array<{
    hash: string;
    digest: {
      sourceExternalId: string;
      occurredAt: string;
      dateKey?: string;
      localFacts?: Array<{ dateKey: string }>;
      dailySemanticFacts?: Array<{ dateKey: string }>;
    };
  }>;
}

export interface SyncInput {
  /** Opaque main-process ticket, valid only for this login. */
  userScope: string;
  reason: string;
  scan: (userScope: string, range: 'all') => Promise<SyncScan>;
  acknowledge: (userScope: string, completed: unknown[], summary: SyncSummary, options: { bootstrapComplete: boolean; scanId?: string }) => Promise<unknown>;
  postDigest: (digest: unknown) => Promise<{ factCount: number; affectedDates: string[] }>;
  reconcile: (payload: unknown) => Promise<unknown>;
  sleep?: (milliseconds: number) => Promise<void>;
  concurrency?: number;
  signal?: AbortSignal;
}

function retryable(error: unknown) {
  const status = Number((error as any)?.status || (error as any)?.response?.status || 0);
  const kind = (error as { kind?: string })?.kind;
  return kind === 'network' || kind === 'timeout' || status === 429 || status >= 500 || /timeout|temporar|unavailable/i.test(String((error as any)?.message || ''));
}

async function postWithBackoff(input: SyncInput, digest: unknown) {
  const sleep = input.sleep ?? ((milliseconds: number) => new Promise<void>((resolve) => {
    const cancel = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      input.signal?.removeEventListener('abort', cancel);
      resolve();
    }, milliseconds);
    input.signal?.addEventListener('abort', cancel, { once: true });
  }));
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    input.signal?.throwIfAborted();
    try {
      return await input.postDigest(digest);
    } catch (error) {
      input.signal?.throwIfAborted();
      lastError = error;
      if (!retryable(error) || attempt === 2) throw error;
      await sleep(1_000 * (2 ** attempt));
    }
  }
  throw lastError;
}

function localYesterday(): string {
  const date = new Date();
  date.setDate(date.getDate() - 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export async function syncChatgptActivity(input: SyncInput) {
  input.signal?.throwIfAborted();
  const result = await input.scan(input.userScope, 'all');
  input.signal?.throwIfAborted();
  if (result.status === 'disabled' || result.status === 'paused') {
    return { status: result.status, activities: 0, checked: 0, changed: 0, skipped: 0 };
  }
  const digests = Array.isArray(result.digests) ? result.digests : [];
  if (result.status === 'unavailable' && !digests.length) {
    return { status: result.status, activities: 0, checked: result.checked, changed: 0, skipped: result.skipped };
  }
  const options = (bootstrapComplete: boolean) => ({ bootstrapComplete, scanId: result.scanId });
  const archiveDates = digests.flatMap((item) => {
    const localDates = Array.isArray(item?.digest?.localFacts) ? item.digest.localFacts.map((fact) => String(fact.dateKey || '')) : [];
    const semanticDates = item.digest.dailySemanticFacts?.map(fact => fact.dateKey) ?? [];
    return [...(localDates.length ? localDates : [String(item.digest.dateKey || '')]), ...semanticDates];
  }).filter(Boolean).sort();
  const affectedDates = new Set<string>();
  let activities = 0;
  let processed = 0;
  let cursor = 0;
  const summary = () => ({
    checked: Number(result.checked || 0),
    changed: Number(result.changed || 0),
    skipped: Number(result.skipped || 0),
    historicalBootstrap: Boolean(result.bootstrap),
    activities,
    processed,
    journalDays: affectedDates.size,
    dateFrom: archiveDates[0] ?? null,
    dateTo: archiveDates.at(-1) ?? null,
  });
  let stopped = false;
  const worker = async () => {
    while (!stopped && cursor < digests.length) {
      input.signal?.throwIfAborted();
      const item = digests[cursor++];
      const response = await postWithBackoff(input, item.digest);
      input.signal?.throwIfAborted();
      activities += Number(response.factCount || 0);
      for (const date of response.affectedDates ?? []) affectedDates.add(date);
      processed += 1;
      await input.acknowledge(input.userScope, [{
        conversationId: item.digest.sourceExternalId,
        hash: item.hash,
        updatedAt: item.digest.occurredAt,
      }], summary(), options(false));
      input.signal?.throwIfAborted();
    }
  };
  // Drain uploads already in flight so the last checkpoint cannot replace
  // a failure with a late "processing" update. Queue the rest for retry.
  const concurrency = Math.min(Math.max(input.concurrency ?? 2, 1), digests.length);
  const outcomes = await Promise.allSettled(Array.from({ length: concurrency }, () => worker().catch((error) => {
    stopped = true;
    throw error;
  })));
  const failure = outcomes.find(outcome => outcome.status === 'rejected');
  if (failure) throw failure.reason;
  input.signal?.throwIfAborted();
  await input.reconcile({
    affectedDates: [...affectedDates].sort(),
    finalizeThrough: localYesterday(),
    checked: Number(result.checked || 0),
    changed: Number(result.changed || 0),
    skipped: Number(result.skipped || 0),
    historicalBootstrap: Boolean(result.bootstrap),
  });
  input.signal?.throwIfAborted();
  await input.acknowledge(input.userScope, [], summary(), options(result.status === 'enabled' && Boolean(result.bootstrap)));
  input.signal?.throwIfAborted();
  return { status: result.status, ...summary() };
}
