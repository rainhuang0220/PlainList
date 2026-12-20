/**
 * PlainList Electron 主进程入口
 *
 * 职责：
 *  - 加载 Vite 构建产物的 dist/index.html
 *  - 创建 BrowserWindow，加载包含生产 API 配置的渲染产物
 *  - 提供应用生命周期管理（macOS dock 行为、窗口关闭等）
 *
 * 注意：
 *  - 文件用 .cjs 避免 ESM/CJS 互操作问题（package.json 顶层是 type: module）
 *  - 打包后路径用 app.getAppPath() 解析，确保开发态 / 打包态都能用
 */
const { app, BrowserWindow, shell, Menu, dialog, ipcMain, net, powerMonitor } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { fileURLToPath } = require('node:url');
const { createFishSession } = require('./fishtime-session.cjs');
const { createWidgetPermissions } = require('./widget-permissions.cjs');
const { startFishTimeLocal } = require('./fishtime-local.cjs');
const { createChatgptSyncSession } = require('./chatgpt-sync-session.cjs');
const { createDesktopApiSession, PRODUCTION_API_ORIGIN } = require('./desktop-api.cjs');
const { createChatgptSyncSignalCoordinator } = require('./chatgpt-sync-scheduler.cjs');

const isDev = !app.isPackaged;
const APP_NAME = 'PlainList';

let mainWindow = null;
function watchLibrary(rootPath, ticket) {
  const signals = createChatgptSyncSignalCoordinator({
    notify: (reason) => mainWindow?.webContents.send('chatgpt-local-sync:requested', ticket, reason),
    now: () => new Date(),
    debounceMilliseconds: 30_000,
    setTimer: setTimeout,
    clearTimer: clearTimeout,
  });
  let watcher;
  try {
    watcher = fs.watch(path.join(rootPath, 'JSON'), { recursive: true }, signals.markDirty);
    watcher.on('error', signals.markDirty);
  } catch {
    signals.markDirty();
  }
  return {
    stop() { signals.stop(); watcher?.close(); },
    wake() { signals.request('wake'); },
  };
}

const sync = createChatgptSyncSession({
  origin: PRODUCTION_API_ORIGIN,
  stateFile: path.join(app.getPath('userData'), 'chatgpt-local-sync-state.json'),
  watch: watchLibrary,
  choose: async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory', 'createDirectory'],
      title: '为当前账号连接 ChatGPT 资料库',
      buttonLabel: '授权同步',
    });
    return result.canceled ? null : result.filePaths[0];
  },
});
const widgetPermissions = createWidgetPermissions();
const fish = createFishSession({
  root: path.join(app.getPath('userData'), 'fishtime-v2', 'plainlist.space'),
  start: ({ userDataPath }) => startFishTimeLocal({
    userDataPath, staticDir: path.join(__dirname, 'fishtime-web'),
  }),
});
const desktopApi = createDesktopApiSession(net.fetch, identity => {
  if (!identity) widgetPermissions.setFocusOrigin(null);
  sync.authenticate(identity);
  fish.authenticate(identity);
});

function handle(channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    const contents = mainWindow?.webContents;
    const frame = event.senderFrame;
    if (!contents || event.sender !== contents || frame !== contents.mainFrame ||
        !frame?.url.startsWith('file://') || fileURLToPath(frame.url) !== resolveIndexHtml()) {
      throw new Error('Unauthorized desktop request');
    }
    return handler(...args);
  });
}

handle('focus-bay:origin', widgetPermissions.setFocusOrigin);
handle('fishtime:control', fish.control);
handle('desktop-api:request', desktopApi.request);
handle('desktop-api:cancel', desktopApi.cancel);
handle('chatgpt-local-sync:activate', sync.activate);
handle('chatgpt-local-sync:stop', sync.stop);
handle('chatgpt-local-sync:choose-directory', sync.chooseDirectory);
handle('chatgpt-local-sync:status', sync.status);
handle('chatgpt-local-sync:scan', sync.scan);
handle('chatgpt-local-sync:acknowledge', sync.acknowledge);
handle('chatgpt-local-sync:set-paused', sync.setPaused);
handle('chatgpt-local-sync:disable', sync.disable);

function resolveIndexHtml() {
  // 打包后 dist/ 在 Resources/app/dist/
  if (app.isPackaged) {
    return path.join(app.getAppPath(), 'dist', 'index.html');
  }
  // 开发态：从 electron/ 回到 apps/web，再指向 dist
  return path.join(__dirname, '..', 'dist', 'index.html');
}

function resolveAppIcon() {
  // icon.icns 在 build/ 下；找不到时 macOS 会用默认
  const candidates = [
    path.join(__dirname, '..', 'build', 'icon.icns'),
    path.join(__dirname, '..', 'build', 'icon.png'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

function createMainWindow() {
  const iconPath = resolveAppIcon();

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 1024,
    minHeight: 680,
    title: APP_NAME,
    backgroundColor: '#F7F7F7',
    ...(iconPath ? { icon: iconPath } : {}),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 16, y: 16 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false, // preload 里需要 require node
      webSecurity: true,
    },
  });

  const indexHtml = resolveIndexHtml();
  if (!fs.existsSync(indexHtml)) {
    dialog.showErrorBox(
      APP_NAME,
      `找不到构建产物：${indexHtml}\n请先运行 npm run build (apps/web)。`,
    );
    app.quit();
    return;
  }

  const ses = mainWindow.webContents.session;
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    callback(wc === mainWindow?.webContents &&
      widgetPermissions.allows(permission, details.requestingUrl, details));
  });
  ses.setPermissionCheckHandler((wc, permission, origin, details) =>
    wc === mainWindow?.webContents && widgetPermissions.allows(permission, origin, details));
  ses.setDevicePermissionHandler(() => false);

  mainWindow.webContents.on('did-navigate', desktopApi.reset);
  mainWindow.webContents.on('render-process-gone', desktopApi.reset);
  mainWindow.loadFile(indexHtml);

  // 应用内页面（file://，如 guide.html）用新窗口打开；外部链接用系统浏览器
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('file://')) {
      const child = new BrowserWindow({
        width: 1024,
        height: 780,
        title: APP_NAME,
        parent: mainWindow,
      });
      child.loadURL(url);
      return { action: 'deny' };
    }
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    desktopApi.reset();
    mainWindow = null;
  });

  if (isDev) {
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  }
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac
      ? [{
          label: APP_NAME,
          submenu: [
            { role: 'about', label: `关于 ${APP_NAME}` },
            { type: 'separator' },
            { role: 'services', label: '服务' },
            { type: 'separator' },
            { role: 'hide', label: `隐藏 ${APP_NAME}` },
            { role: 'hideOthers', label: '隐藏其他' },
            { role: 'unhide', label: '全部显示' },
            { type: 'separator' },
            { role: 'quit', label: `退出 ${APP_NAME}` },
          ],
        }]
      : []),
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新加载' },
        { role: 'forceReload', label: '强制重新加载' },
        { role: 'toggleDevTools', label: '切换开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '切换全屏' },
      ],
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        { role: 'zoom', label: '缩放' },
        ...(isMac
          ? [
              { type: 'separator' },
              { role: 'front', label: '全部置顶' },
            ]
          : [{ role: 'close', label: '关闭' }]),
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(async () => {
  powerMonitor.on('resume', sync.wake);
  buildMenu();
  createMainWindow();

  app.on('activate', () => {
    // macOS: 点 dock 图标且没有窗口时重开
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

let flushed = false;
app.on('before-quit', event => {
  if (flushed) return;
  event.preventDefault();
  desktopApi.reset();
  fish.idle().finally(() => {
    flushed = true;
    app.quit();
  });
});

app.on('window-all-closed', () => {
  // macOS 通常保持应用活跃，但这里遵循 PlainList 风格，关闭即退出
  if (process.platform !== 'darwin') {
    app.quit();
  } else {
    app.quit();
  }
});

// 阻止主窗口误跳到外部地址；放行 file:// 与本地/云端 widget iframe。
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-navigate', (event, url) => {
    const currentUrl = contents.getURL();
    if (url === currentUrl) return;
    if (url.startsWith('file://')) return;
    if (/^https?:\/\/127\.0\.0\.1(?::\d+)?\//i.test(url)) return;
    if (/^https?:\/\/localhost(?::\d+)?\//i.test(url)) return;
    if (/^https:\/\/plainlist\.space(?::\d+)?\//i.test(url)) return;
    event.preventDefault();
    shell.openExternal(url);
  });
});
