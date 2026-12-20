const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');

async function setup(t, handle, {
  signedIn = true, width = 1366, android = false, assets = [],
  timezoneId = 'Asia/Shanghai', fixedTime = '2026-12-20T10:00:00+08:00',
} = {}) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width, height: 844 }, timezoneId,
    serviceWorkers: 'block', hasTouch: width < 600, locale: 'zh-CN',
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  page.setDefaultTimeout(5000);
  await page.clock.setFixedTime(new Date(fixedTime));
  if (android) await page.addInitScript(({ signedIn }) => {
    // Simulate the Android bridge, deliberately without a Capacitor UA.
    window.androidBridge = {};
    const events = {};
    window.calls = [];
    window.fire = (event, data = {}) => events[event]?.(data);
    const methods = {
      App: ['addListener', 'minimizeApp'], Preferences: ['get', 'set', 'remove'],
      Keyboard: ['addListener', 'hide'], StatusBar: ['setStyle'], SplashScreen: ['hide'],
      LocalNotifications: ['checkPermissions', 'requestPermissions', 'getPending', 'cancel', 'schedule',
        'getDeliveredNotifications', 'removeDeliveredNotifications'],
    };
    window.Capacitor = {
      PluginHeaders: Object.entries(methods).map(([name, names]) => ({
        name, methods: names.map(name => ({ name, rtype: name === 'addListener' ? 'callback' : 'promise' })),
      })),
      nativeCallback(plugin, method, args, callback) {
        events[args.eventName] = callback;
        return args.eventName;
      },
      async nativePromise(plugin, method, args) {
        window.calls.push(plugin + '.' + method);
        if (method === 'get') return { value: args.key === 'pl_token' && signedIn ? 'alpha' : null };
        if (method === 'getPending' || method === 'getDeliveredNotifications') return { notifications: [] };
        if (method === 'checkPermissions') return { display: 'prompt' };
        if (method === 'requestPermissions') return { display: 'granted' };
        if (plugin === 'StatusBar') throw new Error('Unavailable plugin');
        return {};
      },
    };
  }, { signedIn });
  if (signedIn) await page.addInitScript(() => sessionStorage.setItem('pl_token', 'alpha'));
  const dist = path.resolve(__dirname, '../dist');
  await page.route('**/*', async route => {
    const req = route.request();
    const { host, pathname } = new URL(req.url());
    if (host !== 'app.invalid' && !(android && host === 'plainlist.space' && pathname.startsWith('/api/'))) return route.abort();
    if (!pathname.startsWith('/api/')) {
      if (pathname.startsWith('/assets/')) assets.push(pathname);
      if (pathname === '/download') return route.fulfill({ contentType: 'text/html', body: 'download' });
      const file = path.join(dist, pathname === '/' ? 'index.html' : pathname);
      if (!file.startsWith(dist + path.sep)) return route.abort();
      return route.fulfill({ path: file });
    }
    const name = pathname.slice(4);
    const response = await handle(name, req);
    if (response === false) return route.abort();
    const defaults = {
      '/auth/me': { userId: 5, username: 'alpha', isAdmin: false },
      '/marketplace/my-plugins': [{ pluginId: 'theme-pack', enabled: true }],
      '/marketplace/search': { plugins: [], total: 0 },
      '/marketplace/active-theme': { themeId: 'default' },
      '/marketplace/detail/theme-pack/manifest': { themes: [] },
      '/duration-chart-prefs': { hiddenPlanIds: [], merges: [], version: 0 },
      '/reviews': { entries: {} },
      '/reviews/index': [],
      '/reviews/weekly-summary': { status: 'unavailable', notice: 'no_data' },
      '/plans': [],
    };
    return route.fulfill(response ?? { json: defaults[name] ?? {} });
  });
  await page.goto('https://app.invalid/');
  return page;
}

module.exports = { setup };
