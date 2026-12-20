/**
 * PlainList Electron preload
 *
 * 通过 contextBridge 暴露一个最小化的 bridge 给渲染进程。
 * FishTime 在桌面端走本机前台应用监测（见 fishtime-local.cjs）。
 */
const { contextBridge, ipcRenderer } = require('electron');

// Keep in sync with fishtime-local.cjs DEFAULT_PORT
const FISHTIME_LOCAL_URL = 'http://127.0.0.1:18765/';

contextBridge.exposeInMainWorld('plainlistDesktop', {
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
  /** When set, marketplace routes the FishTime iframe here instead of cloud WakaTime. */
  setFocusOrigin: origin => ipcRenderer.invoke('focus-bay:origin', origin),
  fishTime: (userId, token, action) => ipcRenderer.invoke('fishtime:control', userId, token, action),
  fishtimeLocalUrl: FISHTIME_LOCAL_URL,
  api: {
    request: (payload) => ipcRenderer.invoke('desktop-api:request', payload),
    cancel: (requestId) => ipcRenderer.invoke('desktop-api:cancel', requestId),
  },
  chatgptLocalSync: {
    activate: (userId, token) => ipcRenderer.invoke('chatgpt-local-sync:activate', userId, token),
    stop: (ticket) => ipcRenderer.invoke('chatgpt-local-sync:stop', ticket),
    chooseDirectory: (ticket) => ipcRenderer.invoke('chatgpt-local-sync:choose-directory', ticket),
    status: (ticket) => ipcRenderer.invoke('chatgpt-local-sync:status', ticket),
    scan: (ticket, bootstrapWindow) => ipcRenderer.invoke('chatgpt-local-sync:scan', ticket, bootstrapWindow),
    acknowledge: (ticket, completed, summary, options) => ipcRenderer.invoke('chatgpt-local-sync:acknowledge', ticket, completed, summary, options),
    setPaused: (ticket, paused) => ipcRenderer.invoke('chatgpt-local-sync:set-paused', ticket, paused),
    confirmDisconnect: (ticket) => ipcRenderer.invoke('chatgpt-local-sync:confirm-disconnect', ticket),
    disable: (ticket) => ipcRenderer.invoke('chatgpt-local-sync:disable', ticket),
    onSyncRequested: (ticket, listener) => {
      const callback = (_event, current, reason) => { if (ticket === current) listener(reason); };
      ipcRenderer.on('chatgpt-local-sync:requested', callback);
      return () => ipcRenderer.removeListener('chatgpt-local-sync:requested', callback);
    },
  },
});
