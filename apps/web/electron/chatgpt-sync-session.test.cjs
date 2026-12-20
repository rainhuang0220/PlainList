const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createChatgptSyncSession } = require('./chatgpt-sync-session.cjs');

function deferredPromise() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

const stateFile = '/mock/sync.json';
const alice = { userId: 1, token: 'one-time-alice-token' };
const bob = { userId: 2, token: 'one-time-bob-token' };
const legacy = { rootPath: '/mock/old-global', users: { reader: {} }, lastResult: { checked: 99 } };

function harness(t) {
  const files = new Map([[stateFile, JSON.stringify(legacy)]]);
  const fs = {
    readFile: async (file) => files.get(file),
    mkdir: async () => {},
    writeFile: async (file, data, options) => {
      assert.notEqual(file, stateFile);
      assert.equal(options.mode, 0o600);
      files.set(file, data);
    },
    rename: async (tmp, file) => { files.set(file, files.get(tmp)); files.delete(tmp); },
    unlink: async (file) => { files.delete(file); },
  };
  const choose = t.mock.fn(async () => '/mock/library-a');
  const scan = t.mock.fn(async () => ({ archives: [], issues: [] }));
  const stop = t.mock.fn();
  const watch = t.mock.fn(() => ({ stop, wake: () => {} }));
  const create = (origin = 'https://a.example') => createChatgptSyncSession({ origin, stateFile, fs, choose, scan, watch });
  const sync = create();
  const login = (identity = alice, session = sync) => {
    session.authenticate(identity);
    return session.activate(identity.userId, identity.token);
  };
  return { create, sync, login, choose, scan, watch, stop, files, fs };
}

test('legacy global permission cannot start a watch or reveal any directory before explicit authorization', async (t) => {
  const { sync, scan, watch, files } = harness(t);
  assert.throws(() => sync.activate(alice.userId, alice.token));
  sync.authenticate(alice);
  assert.throws(() => sync.activate(bob.userId, alice.token));
  assert.throws(() => sync.activate(alice.userId, bob.token));
  const session = sync.activate(alice.userId, alice.token);
  assert.throws(() => sync.activate(alice.userId, alice.token));
  assert.equal((await sync.status(session)).rootName, null);
  assert.equal((await sync.scan(session)).status, 'disabled');
  assert.equal(scan.mock.callCount(), 0);
  assert.equal(watch.mock.callCount(), 0);
  assert.equal(files.get(stateFile), JSON.stringify(legacy));
});

test('grants follow service and stable account, never the previous login', async (t) => {
  const { sync, login, scan, watch, stop, create, files } = harness(t);
  const a = login();
  await sync.chooseDirectory(a);
  assert.equal(watch.mock.callCount(), 1);
  const b = login(bob);
  assert.equal(stop.mock.callCount(), 1);
  await assert.rejects(async () => sync.scan(a));
  assert.equal((await sync.status(b)).rootName, null);
  assert.equal((await sync.scan(b)).status, 'disabled');
  assert.equal(scan.mock.callCount(), 0);
  const other = create('https://b.example');
  assert.equal((await other.status(login(alice, other))).rootName, null);
  const next = login({ ...alice, token: 'rotated' });
  assert.equal((await sync.status(next)).rootName, 'library-a');
  await sync.scan(next);
  assert.equal(watch.mock.callCount(), 2);
  assert.equal(scan.mock.calls[0].arguments[0], '/mock/library-a');
  assert.ok(!files.get(stateFile).includes(alice.token));
  sync.stop(next);
  assert.equal(stop.mock.callCount(), 2);
  await assert.rejects(async () => sync.status(next));
});

test('parallel confirmations merge and an interrupted replacement leaves the previous file intact', async (t) => {
  const { sync, login, files, fs } = harness(t);
  const session = login();
  await sync.chooseDirectory(session);
  const { scanId } = await sync.scan(session);
  const ack = (id) => sync.acknowledge(session, [{ conversationId: id, hash: 'hash-' + id }], {}, { scanId });
  await Promise.all([ack('first'), ack('second')]);
  const previous = files.get(stateFile);
  assert.match(previous, /hash-first/);
  assert.match(previous, /hash-second/);
  const rename = fs.rename;
  fs.rename = async () => { throw new Error('disk full'); };
  await assert.rejects(ack('third'), /disk full/);
  assert.equal(files.get(stateFile), previous);
  assert.equal(files.size, 1);
  fs.rename = rename;
  await ack('third');
  assert.match(files.get(stateFile), /hash-third/);
});

test('pausing, switching libraries and disconnecting revoke old scans and checkpoints', async (t) => {
  const { sync, login, choose, stop, files } = harness(t);
  const session = login();
  await sync.chooseDirectory(session);
  const { scanId } = await sync.scan(session);
  const ack = (id) => sync.acknowledge(session, [{ conversationId: 'one', hash: 'hash-one' }], {}, { scanId: id, bootstrapComplete: true });
  await ack(scanId);
  await sync.setPaused(session, true);
  assert.equal(stop.mock.callCount(), 1);
  assert.equal((await sync.scan(session)).status, 'paused');
  await sync.setPaused(session, false);
  await assert.rejects(async () => ack(scanId));
  const resumed = await sync.scan(session);
  assert.equal(resumed.bootstrap, false);
  choose.mock.mockImplementation(async () => '/mock/library-b');
  await sync.chooseDirectory(session);
  await assert.rejects(async () => ack(resumed.scanId));
  assert.equal((await sync.scan(session)).bootstrap, true);
  assert.ok(!files.get(stateFile).includes('hash-one'));
  await sync.disable(session);
  assert.equal((await sync.status(session)).rootName, null);
  assert.equal((await sync.scan(session)).status, 'disabled');
});

test('logout invalidates a pending folder picker, active scan and scheduled file replacement', async (t) => {
  const { sync, login, choose, scan, fs, files } = harness(t);
  const a = login();
  const deferred = deferredPromise();
  choose.mock.mockImplementationOnce(() => deferred.promise);
  const picking = sync.chooseDirectory(a);
  sync.stop(a);
  deferred.resolve('/mock/late');
  await assert.rejects(picking);
  const b = login(bob);
  assert.equal((await sync.status(b)).rootName, null);
  await sync.chooseDirectory(b);
  const waiting = deferredPromise();
  const began = deferredPromise();
  scan.mock.mockImplementationOnce((_root, signal) => { began.resolve(signal); return waiting.promise; });
  const scanning = sync.scan(b);
  const signal = await began.promise;
  sync.stop(b);
  assert.equal(signal.aborted, true);
  waiting.resolve({ archives: [], issues: [] });
  await assert.rejects(scanning);
  const next = login(bob);
  const { scanId } = await sync.scan(next);
  const previous = files.get(stateFile);
  const write = fs.writeFile;
  fs.writeFile = async (...args) => { await write(...args); sync.stop(next); };
  await assert.rejects(sync.acknowledge(next, [], {}, { scanId, bootstrapComplete: true }));
  assert.equal(files.get(stateFile), previous);
  assert.equal(files.size, 1);
});

test('a delayed folder selection cannot restore permissions after a disconnect', async (t) => {
  const { sync, login, choose } = harness(t);
  const ticket = login();
  await sync.chooseDirectory(ticket);
  const selection = deferredPromise();
  choose.mock.mockImplementationOnce(() => selection.promise);
  const pending = sync.chooseDirectory(ticket);
  await sync.disable(ticket);
  selection.resolve('/mock/late');
  await assert.rejects(pending);
  assert.equal((await sync.status(ticket)).rootName, null);
});

test('only confirmed hashes are skipped after restart, separately for each account using the same folder', async (t) => {
  const { sync, login, scan, create } = harness(t);
  const { parseArchive } = require('./chatgpt-local-sync.cjs');
  const archive = parseArchive({
    conversation_id: 'same', update_time: '2026-09-10T08:00:00Z',
    messages: [{ message_id: '1', role: 'user', occurred_at: '2026-09-10T08:00:00Z', content: '修复测试' }],
  });
  scan.mock.mockImplementation(async () => ({ archives: [archive], issues: [] }));
  const a = login();
  await sync.chooseDirectory(a);
  const result = await sync.scan(a);
  assert.equal(result.changed, 1);
  await sync.acknowledge(a, [{ conversationId: 'same', hash: result.digests[0].hash }], {}, { scanId: result.scanId });
  sync.stop(a);
  const restarted = create();
  const b = login(bob, restarted);
  await restarted.chooseDirectory(b);
  assert.equal((await restarted.scan(b)).changed, 1);
  const again = login(alice, restarted);
  const after = await restarted.scan(again);
  assert.equal(after.changed, 0);
  assert.equal(after.skipped, 1);
});

test('main and preload bind sync to the authenticated app frame and revoke it on reload', async (t) => {
  const { EventEmitter } = require('node:events');
  const { readFileSync } = require('node:fs');
  const { pathToFileURL } = require('node:url');
  const { runInNewContext } = require('node:vm');
  const { sync, stop } = harness(t);
  const handlers = new Map();
  const contents = new EventEmitter();
  contents.setWindowOpenHandler = () => {};
  contents.session = {
    setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {},
  };
  const sender = { sender: contents };
  const ready = deferredPromise();
  let bridge;
  const electron = {
    app: {
      isPackaged: true, getPath: () => '/mock', getAppPath: () => '/mock/app',
      whenReady: () => Promise.resolve(), on() {},
    },
    BrowserWindow: class extends EventEmitter {
      webContents = contents;
      loadFile(file) {
        sender.senderFrame = contents.mainFrame = { url: pathToFileURL(file).href };
        ready.resolve();
      }
    },
    Menu: { setApplicationMenu() {}, buildFromTemplate() {} },
    powerMonitor: { on() {} },
    net: { fetch: async () => Response.json(alice) },
    contextBridge: { exposeInMainWorld: (_name, api) => { bridge = api; } },
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    ipcRenderer: Object.assign(new EventEmitter(), {
      invoke: async (channel, ...args) => handlers.get(channel)(sender, ...args),
    }),
  };
  function mockRequire(name) {
    if (name === 'electron') return electron;
    if (name === 'node:fs') return { existsSync: () => true };
    if (name === './fishtime-local.cjs') return { startFishTimeLocal: async () => null };
    if (name === './chatgpt-sync-session.cjs') return { createChatgptSyncSession: () => sync };
    return require(name);
  }
  for (const file of ['main.cjs', 'preload.cjs']) {
    runInNewContext(readFileSync(require.resolve('./' + file), 'utf8'), {
      __dirname, process: { platform: 'darwin', versions: {} }, require: mockRequire,
    });
  }
  await ready.promise;
  const desktop = bridge.chatgptLocalSync;
  await bridge.api.request({ method: 'POST', path: '/auth/login', requestId: 'login' });
  const ticket = await desktop.activate(alice.userId, alice.token);
  await desktop.chooseDirectory(ticket);
  sender.senderFrame = { ...contents.mainFrame };
  await assert.rejects(desktop.scan(ticket), /Unauthorized/);
  sender.senderFrame = contents.mainFrame;
  assert.equal((await desktop.scan(ticket)).status, 'enabled');
  const requested = t.mock.fn();
  const off = desktop.onSyncRequested(ticket, requested);
  electron.ipcRenderer.emit('chatgpt-local-sync:requested', null, 'expired', 'wake');
  electron.ipcRenderer.emit('chatgpt-local-sync:requested', null, ticket, 'wake');
  off();
  electron.ipcRenderer.emit('chatgpt-local-sync:requested', null, ticket, 'wake');
  assert.equal(requested.mock.callCount(), 1);
  contents.emit('did-navigate');
  assert.equal(stop.mock.callCount(), 1);
  await assert.rejects(desktop.scan(ticket));
  await assert.rejects(desktop.activate(alice.userId, alice.token));
});

test('a versioned legacy file also requires explicit reauthorization', async (t) => {
  const { sync, login, files } = harness(t);
  files.set(stateFile, JSON.stringify({ version: 1, ...legacy }));
  const ticket = login();
  assert.equal((await sync.status(ticket)).status, 'disabled');
  assert.equal((await sync.chooseDirectory(ticket)).status, 'enabled');
  assert.equal((await sync.status(ticket)).rootName, 'library-a');
});

test('reports invalid archives without paths and retries a pending disconnect only for its owner', async t => {
  const { login, sync, scan, create, files } = harness(t);
  const ticket = login();
  await sync.chooseDirectory(ticket);
  scan.mock.mockImplementationOnce(async () => ({
    archives: [], issues: [{ code: 'missing_conversation_id', path: '/private/broken.json', retryable: false }],
  }));
  const result = await sync.scan(ticket);
  assert.equal(result.checked, 1);
  assert.equal(result.skipped, 1);
  assert.deepEqual(result.issues, ['missing_conversation_id']);
  assert.ok(!JSON.stringify(result).includes('private'));
  await sync.disable(ticket);
  assert.ok(!files.get(stateFile).includes('library-a'));
  const after = create();
  assert.equal((await after.scan(login(bob, after))).pendingDisconnect, false);
  const next = login(alice, after);
  assert.equal((await after.scan(next)).pendingDisconnect, true);
  await after.confirmDisconnect(next);
  assert.equal((await after.scan(next)).pendingDisconnect, false);
});
