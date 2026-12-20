const { randomUUID } = require('node:crypto');
const path = require('node:path');
const {
  archiveMeetsHistoricalStart, buildLocalDigest, DEFAULT_HISTORICAL_START_DATE,
  detectChangedArchives, scanArchiveDirectory,
} = require('./chatgpt-local-sync.cjs');

function publicStatus(library) {
  return {
    status: !library ? 'disabled' : library.paused ? 'paused' : 'enabled',
    rootName: library ? path.basename(library.rootPath) : null,
    lastSyncAt: library?.lastSyncAt ?? null,
    lastResult: library?.lastResult ?? null,
  };
}

function scanResult(library, scan, bootstrapWindow, scanId) {
  const detected = detectChangedArchives(scan.archives, library.archives);
  const days = bootstrapWindow === 'all' ? null : Math.max(0, Number(bootstrapWindow) || 0);
  const cutoff = days === null ? null : days === 0
    ? new Date().setHours(0, 0, 0, 0)
    : Date.now() - days * 86_400_000;
  const bootstrap = !library.bootstrapComplete;
  const eligible = [];
  const skippedArchives = [];
  for (const archive of detected.changed) {
    if (archiveMeetsHistoricalStart(archive, DEFAULT_HISTORICAL_START_DATE)
        && (!bootstrap || cutoff === null || Date.parse(archive.updatedAt) >= cutoff)) {
      eligible.push({ hash: archive.canonicalHash, digest: buildLocalDigest(archive) });
    } else {
      skippedArchives.push({ conversationId: archive.conversationId, hash: archive.canonicalHash, updatedAt: archive.updatedAt, skip: true });
    }
  }
  const codes = scan.issues.map(issue => issue.code);
  if (eligible.some(item => item.digest.truncatedFacts)) codes.push('facts_truncated');
  const unavailable = scan.issues.some(issue => issue.code === 'directory_unavailable') && !scan.archives.length;
  return {
    status: unavailable ? 'unavailable' : 'enabled',
    scanId, checked: scan.archives.length + scan.issues.length, changed: eligible.length,
    skipped: detected.unchanged.length + skippedArchives.length + scan.issues.length, bootstrap,
    issues: [...new Set(codes)], digests: eligible, skippedArchives,
  };
}

function checkpoint(library, completed, summary, bootstrapComplete) {
  const now = new Date().toISOString();
  for (const item of completed) {
    const id = String(item?.conversationId || '');
    const hash = String(item?.hash || '');
    if (!id || !hash) continue;
    // Only the hash is needed for change detection. Keep arbitrary archive IDs as own keys.
    Object.defineProperty(library.archives, id, {
      value: { lastProcessedHash: hash, processingStatus: item.skip ? 'bootstrap_skipped' : 'up_to_date' },
      enumerable: true, configurable: true,
    });
  }
  library.lastSyncAt = now;
  if (bootstrapComplete) library.bootstrapComplete = true;
  library.lastResult = {
    issues: summary.issues ?? [],
    checked: Number(summary.checked || 0), changed: Number(summary.changed || 0), skipped: Number(summary.skipped || 0),
    activities: Number(summary.activities || 0), processed: Number(summary.processed || 0), journalDays: Number(summary.journalDays || 0),
    dateFrom: summary.dateFrom ? String(summary.dateFrom) : null, dateTo: summary.dateTo ? String(summary.dateTo) : null,
    historicalBootstrap: Boolean(summary.historicalBootstrap), bootstrapComplete: Boolean(bootstrapComplete),
  };
}

// Only main-process authentication responses can supply the owner. The renderer
// gets a transient session ticket; neither it nor the credential is persisted.
function createChatgptSyncSession({
  origin, stateFile, choose, watch, scan = scanArchiveDirectory, fs = require('node:fs/promises'),
}) {
  let identity = null;
  let active = null;
  let queue = Promise.resolve();

  function retireLibrary() {
    active?.scan?.controller.abort();
    active?.watcher?.stop();
    if (active) {
      active.revision += 1;
      active.scan = null;
      active.watcher = null;
    }
  }
  function authenticate(next) {
    retireLibrary();
    active = null;
    identity = next;
  }
  function activate(userId, token) {
    if (!identity || !Number.isSafeInteger(userId) || userId <= 0 || identity.userId !== userId || !token || identity.token !== token) {
      throw new Error('Desktop sync requires a verified account');
    }
    retireLibrary();
    identity = null;
    active = { ticket: randomUUID(), revision: 0, owner: JSON.stringify([origin, userId]) };
    return active.ticket;
  }
  function current(ticket, scanId) {
    if (!active || active.ticket !== ticket || (scanId !== undefined && (!scanId || active.scan?.id !== scanId))) {
      throw new Error('Desktop sync session expired');
    }
    return active;
  }
  async function read() {
    try {
      const state = JSON.parse(await fs.readFile(stateFile, 'utf8'));
      if (state?.version === 2 && state.accounts) return state;
      // Global v1 paths and username-based hashes have no verifiable owner.
      if (state?.version !== undefined && state.version !== 1) throw new Error('Unsupported sync state version');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    return { version: 2, accounts: {} };
  }
  async function write(state, guard) {
    await fs.mkdir(path.dirname(stateFile), { recursive: true });
    const tmp = stateFile + '.' + randomUUID() + '.tmp';
    try {
      await fs.writeFile(tmp, JSON.stringify(state) + '\n', { flag: 'wx', mode: 0o600 });
      guard();
      await fs.rename(tmp, stateFile);
    } catch (error) {
      await fs.unlink(tmp).catch(() => {});
      throw error;
    }
  }
  // Serialize the whole read/modify/rename cycle across both parallel digest
  // workers and account changes. Folder dialogs and archive reads stay outside.
  function access(ticket, operation, { save = false, scanId } = {}) {
    const guard = () => current(ticket, scanId);
    const result = queue.then(async () => {
      guard();
      const state = await read();
      const session = guard();
      const value = operation(state.accounts, session, state);
      if (save) await write(state, guard);
      guard();
      return value;
    });
    queue = result.catch(() => {});
    return result;
  }
  function observe(library, ticket) {
    const session = current(ticket);
    if (library && !library.paused && !session.watcher) session.watcher = watch(library.rootPath, ticket);
  }
  async function updateLibrary(ticket, change) {
    current(ticket);
    retireLibrary();
    const revision = active.revision;
    const library = await access(ticket, (accounts, { owner }, state) => {
      const next = change(accounts[owner]);
      if (next) {
        accounts[owner] = next;
        delete state.pendingDisconnect?.[owner];
      } else {
        delete accounts[owner];
        (state.pendingDisconnect ??= {})[owner] = true;
      }
      return next;
    }, { save: true });
    if (current(ticket).revision === revision) observe(library, ticket);
    return publicStatus(library);
  }

  return {
    authenticate, activate,
    stop(ticket) {
      if (active && active.ticket === ticket) authenticate(null);
    },
    wake() { active?.watcher?.wake(); },
    status(ticket) {
      return access(ticket, (accounts, { owner }) => publicStatus(accounts[owner]));
    },
    async chooseDirectory(ticket) {
      const { revision } = current(ticket);
      const rootPath = await choose();
      if (current(ticket).revision !== revision) throw new Error('Desktop library changed');
      if (!rootPath) return { canceled: true };
      return updateLibrary(ticket, (library) => library?.rootPath === rootPath
        ? { ...library, paused: false }
        : { rootPath, paused: false, archives: {}, bootstrapComplete: false });
    },
    setPaused(ticket, paused) {
      return updateLibrary(ticket, (library) => library && { ...library, paused: Boolean(paused) });
    },
    disable(ticket) {
      return updateLibrary(ticket, () => null);
    },
    confirmDisconnect(ticket) {
      return access(ticket, (_, { owner }, state) => {
        delete state.pendingDisconnect?.[owner];
      }, { save: true });
    },
    async scan(ticket, bootstrapWindow = 'all') {
      const { revision } = current(ticket);
      const { library, pendingDisconnect } = await access(ticket, (accounts, { owner }, state) => ({
        library: accounts[owner], pendingDisconnect: Boolean(state.pendingDisconnect?.[owner]),
      }));
      const session = current(ticket);
      if (session.revision !== revision) throw new Error('Desktop library changed');
      if (!library || library.paused) {
        return { status: publicStatus(library).status, pendingDisconnect, checked: 0, changed: 0, skipped: 0, digests: [] };
      }
      observe(library, ticket);
      session.scan?.controller.abort();
      const request = { id: randomUUID(), controller: new AbortController() };
      session.scan = request;
      const result = await scan(library.rootPath, request.controller.signal);
      current(ticket, request.id);
      // Deleting a watched directory can deliver a rename without an error.
      // Do not keep watching an inode that the replacement folder won't use.
      if (result.issues.some(issue => issue.code === 'directory_unavailable' && issue.path === path.join(library.rootPath, 'JSON'))) {
        session.watcher?.unavailable?.();
      }
      return scanResult(library, result, bootstrapWindow, request.id);
    },
    acknowledge(ticket, completed, summary, options) {
      return access(ticket, (accounts, { owner }) => {
        const library = accounts[owner];
        if (!library || library.paused) throw new Error('Desktop sync is disabled');
        checkpoint(library, completed, summary, options.bootstrapComplete);
        return { ok: true };
      }, { save: true, scanId: options?.scanId || null });
    },
  };
}

module.exports = { createChatgptSyncSession };
