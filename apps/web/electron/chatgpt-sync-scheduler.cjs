function millisecondsUntilNextLocalMidnight(now = new Date()) {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return Math.max(0, next.getTime() - now.getTime());
}

function createChatgptSyncSignalCoordinator(input) {
  let dirtyTimer = null;
  let midnightTimer = null;
  let stopped = false;
  const scheduleMidnight = () => {
    if (stopped) return;
    midnightTimer = input.setTimer(() => {
      if (stopped) return;
      input.notify('midnight');
      scheduleMidnight();
    }, millisecondsUntilNextLocalMidnight(input.now()));
  };
  scheduleMidnight();
  return {
    request(reason) {
      if (!stopped) input.notify(reason);
    },
    markDirty() {
      if (stopped) return;
      if (dirtyTimer !== null) input.clearTimer(dirtyTimer);
      dirtyTimer = input.setTimer(() => {
        dirtyTimer = null;
        if (!stopped) input.notify('archive-change');
      }, input.debounceMilliseconds);
    },
    stop() {
      stopped = true;
      if (dirtyTimer !== null) input.clearTimer(dirtyTimer);
      if (midnightTimer !== null) input.clearTimer(midnightTimer);
    },
  };
}
// A missing directory or an asynchronous watcher error must not leave a
// permanent placeholder. Retry until the library is reachable or retired.
function watchArchiveDirectory(signals, open, setTimer = setTimeout, clearTimer = clearTimeout) {
  let watcher;
  let retry;
  let stopped = false;
  function failed() {
    if (stopped || retry) return;
    watcher?.close();
    watcher = undefined;
    signals.markDirty();
    retry = setTimer(() => {
      retry = undefined;
      attach();
      if (watcher) signals.request('archive-restored');
    }, 60_000);
  }
  function attach() {
    if (stopped || watcher) return;
    try {
      watcher = open();
      watcher.on('error', failed);
    } catch { failed(); }
  }
  attach();
  return {
    unavailable: failed,
    stop() {
      stopped = true;
      if (retry) clearTimer(retry);
      signals.stop();
      watcher?.close();
    },
    wake() {
      if (retry) clearTimer(retry);
      retry = undefined;
      attach();
      signals.request('wake');
    },
  };
}
module.exports = { createChatgptSyncSignalCoordinator, millisecondsUntilNextLocalMidnight, watchArchiveDirectory };
