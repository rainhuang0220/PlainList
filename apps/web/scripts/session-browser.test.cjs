// Optional production-bundle regression. Build Web, install Playwright + Chromium,
// then run node --test apps/web/scripts/session-browser.test.cjs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');

const dist = path.resolve(__dirname, '../dist');
const day = '2026-12-20';
const users = {
  alpha: { userId: 1, username: 'alpha', token: 'fake-A', isAdmin: false },
  bravo: { userId: 2, username: 'bravo', token: 'fake-B', isAdmin: false },
};
const plans = ['habit', 'todo', 'habit'].map((type, index) => ({
  id: index + 1, type, name: type === 'habit' ? '散步' : '读书',
  scheduledDate: type === 'todo' ? day : null, visibleFrom: '2026-01-01',
  time: ['07:30', '10:00', '20:00'][index], sortOrder: index,
}));

for (const [offline, debounceFirst] of [[false, false], [true, false], [true, true]]) {
  const attemptsBeforeRecovery = debounceFirst ? 2 : 1;
  test(`A → B → A with an unsent diary and AI draft (offline save: ${offline}, autosave before logout: ${debounceFirst})`, async t => {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH });
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width: offline ? 390 : 1366, height: 844 },
      timezoneId: 'Asia/Shanghai', locale: 'zh-CN', serviceWorkers: 'block',
    });
    page.setDefaultTimeout(7000);
    const errors = [], writes = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.clock.install({ time: new Date(day + 'T09:00:00+08:00') });
    await page.addInitScript(() => sessionStorage.setItem('pl_token', 'fake-A'));
    const server = {};
    let pendingYearRead;
    let widgetChecks = 0;
    const personal = { provider: 'openai', baseUrl: 'https://personal.invalid/v1', model: 'reader', timeoutMs: 30000 };
    await page.route('**/*', async route => {
      const req = route.request();
      const { host, pathname } = new URL(req.url());
      if (host !== 'app.invalid') return route.abort();
      if (pathname === '/widget/fishtime/api/status') {
        widgetChecks++;
        if (widgetChecks === 1) return route.fulfill({ status: 503, json: {} });
        return route.fulfill({ json: { configured: true, current_app: [] } });
      }
      if (pathname === '/widget/fishtime/') return route.fulfill({ contentType: 'text/html', body: '<h1>FishTime</h1>' });
      if (!pathname.startsWith('/api/')) {
        const file = path.join(dist, pathname === '/' ? 'index.html' : pathname);
        if (!file.startsWith(dist + path.sep)) return route.abort();
        return route.fulfill({ path: file });
      }
      const auth = req.headers().authorization;
      const body = req.postDataJSON();
      if (req.method() !== 'GET' && pathname !== '/api/reviews/index') writes.push({ auth, body, pathname });
      let json = {};
      switch (pathname) {
        case '/api/auth/me': json = users.alpha; break;
        case '/api/auth/login': json = users[body.username]; break;
        case '/api/auth/accounts': json = []; break;
        case '/api/plans': json = plans; break;
        case '/api/marketplace/my-plugins':
          json = [{ pluginId: 'theme-pack', enabled: true }];
          if (!offline) json.push({ pluginId: 'fishtime', enabled: true });
          break;
        case '/api/marketplace/search':
          json = { plugins: [{ id: 'fishtime', name: 'FishTime', category: 'widget' }], total: 1 };
          break;
        case '/api/marketplace/detail/fishtime/manifest': json = { widgetUrl: '/widget/fishtime/' }; break;
        case '/api/ai-intake/settings':
          json = { ...personal, apiKeyConfigured: true, effectiveSource: 'user',
            serverPreset: { ...personal, baseUrl: 'https://preset.invalid/v1', model: 'preset' } };
          break;
        case '/api/marketplace/active-theme': json = { themeId: 'default' }; break;
        case '/api/marketplace/detail/theme-pack/manifest': json = { themes: [] }; break;
        case '/api/duration-chart-prefs': json = { hiddenPlanIds: [], merges: [] }; break;
        case '/api/reviews/weekly-summary': json = { status: 'unavailable', notice: 'no_data' }; break;
        case '/api/ai-intake':
          json = {
            source: 'ai', items: [{ type: 'todo', time: '10:00', name: 'private' }], discarded: [],
            directives: { clearTodayTodos: true, matchedText: '清空今日任务' },
          };
          break;
        case '/api/reviews/index':
          if (!offline && !pendingYearRead && auth === 'Bearer fake-A' && body.from === '2026-01-01') {
            await new Promise(resolve => { pendingYearRead = resolve; });
            json = [{ dateKey: day, preview: 'late private reply', version: 1, matches: true }];
          } else json = [];
          break;
        case '/api/reviews':
          json = { entries: server[auth] || {} };
          break;
        case '/api/reviews/' + day:
          if (offline && writes.filter(w => w.pathname === pathname).length <= attemptsBeforeRecovery + 1) {
            return route.abort();
          }
          if (body.version !== (server[auth]?.[day]?.version ?? 0)) {
            return route.fulfill({ status: 409, json: { error: '日记已更改' } });
          }
          server[auth] = { [day]: { content: body.content, version: body.version + 1 } };
          json = { ok: true, version: body.version + 1 };
          break;
      }
      return route.fulfill({ json });
    });
    const one = selector => page.locator(selector).first();
    const click = selector => one(selector).click();
    async function ready() {
      await one('.user-menu-trigger').waitFor();
      await one('.app-loader').waitFor({ state: 'detached' });
      await one('.plan-item').waitFor();
      assert.equal(await page.locator('.plan-item').count(), 3);
    }
    async function switchTo(name) {
      await click('.user-menu-trigger');
      await click('.user-menu-item-danger');
      if (name === 'bravo') await page.clock.resume();
      if (!offline) {
        const terminal = one('#term-body input');
        await terminal.fill('pl graphic');
        await terminal.press('Enter');
      }
      await one('.ag-input').fill(name);
      await page.locator('.ag-input').nth(1).fill('testonly');
      await click('.ag-submit');
      await ready();
      await click('.day-secondary-tab:nth-child(2)');
    }
    await page.goto('https://app.invalid/');
    await ready();
    if (!offline) {
      assert.equal(widgetChecks, 0);
      await click('a[href="#s5"]');
      await one('#s5 .cal-grid').waitFor();
      await click('a[href="#s2"]');
      await click('.nav-widget-btn');
      await one('.wp-error').waitFor();
      assert.equal(await page.locator('.wp-frame').count(), 0);
      await click('.wp-error button');
      await one('.wp-frame').waitFor();
      await click('.wp-close');
      assert.equal(widgetChecks, 2);
      await click('.user-menu-trigger');
      await click('.user-menu-item');
      await page.locator('.settings-preset-btn').nth(1).click();
      assert.equal(await one('.settings-field input[type=url]').inputValue(), 'https://preset.invalid/v1');
      assert.equal(await one('.settings-field input[type=password]').inputValue(), '');
      const prompts = [];
      const confirm = dialog => {
        prompts.push(dialog.message());
        return prompts.length === 1 ? dialog.dismiss() : dialog.accept();
      };
      page.on('dialog', confirm);
      await page.keyboard.press('Escape');
      assert.equal(prompts.length, 1);
      assert.equal(await one('.settings-field input[type=url]').inputValue(), 'https://preset.invalid/v1');
      await click('.us-main-x');
      assert.equal(prompts.length, 2);
      page.off('dialog', confirm);
      await click('.user-menu-trigger');
      await click('.user-menu-item');
      assert.equal(await one('.settings-field input[type=url]').inputValue(), personal.baseUrl);
      await click('.us-main-x');
      assert.equal(writes.length, 0);
    }
    await click('.ai-intake-trigger');
    await one('.ai-intake-input').fill('清空今日任务，安排写作');
    await click('.ai-intake-submit');
    await one('.ai-intake-card-name').waitFor();
    assert.equal(await one('.ai-intake-clear-check').isChecked(), false);
    await one('.ai-intake-clear-check').check();
    await click('.ai-intake-close');
    await click('.day-secondary-tab:nth-child(2)');
    // Keep the same account checks on slow machines. Exercise both orders
    // explicitly instead of racing the native menu click against debounce.
    await page.clock.pauseAt(new Date(day + 'T10:00:00+08:00'));
    await one('.review-textarea').fill('A diary');
    if (debounceFirst) {
      await page.clock.runFor(1000);
      await one('.review-save-hint.error').waitFor();
    }
    await switchTo('bravo');
    if (!offline) {
      assert.equal(typeof pendingYearRead, 'function');
      pendingYearRead();
    }
    const reviews = () => writes.filter(w => w.pathname.startsWith('/api/reviews/'));
    const initial = { auth: 'Bearer fake-A', body: { content: 'A diary', version: 0 }, pathname: '/api/reviews/' + day };
    assert.deepEqual(reviews(), Array(attemptsBeforeRecovery).fill(initial));
    assert.equal(await one('.review-textarea').inputValue(), '');
    assert.equal(await page.locator('.review-recovery').count(), 0);
    await click('.ai-intake-trigger');
    assert.equal(await one('.ai-intake-input').inputValue(), '');
    assert.equal(await page.locator('.ai-intake-card-name, .ai-intake-clear-check').count(), 0);
    await click('.ai-intake-close');
    await switchTo('alpha');
    if (offline) {
      await click('.review-recovery summary');
      assert.equal(await one('.review-recovery pre').innerText(), 'A diary');
      const dialogs = [], comparisons = [];
      page.on('dialog', dialog => {
        dialogs.push(dialog.type());
        if (dialog.type() === 'confirm') {
          comparisons.push(dialog.message());
          // Another device creates the diary while A is comparing a recovery
          // draft to the last confirmed (empty) day. That old consent expires.
          if (comparisons.length === 2) server['Bearer fake-A'] = {
            [day]: { content: 'Written elsewhere', version: 1 },
          };
        }
        return dialog.accept();
      });
      await click('.review-recovery button');
      await page.waitForFunction(() => !document.querySelector('.review-recovery button')?.disabled);
      assert.deepEqual(dialogs, ['confirm', 'alert']);
      await click('.review-recovery button');
      await page.waitForFunction(() => !document.querySelector('.review-recovery button')?.disabled);
      assert.deepEqual(dialogs, ['confirm', 'alert', 'confirm', 'alert']);
      assert.equal(await one('.review-recovery pre').innerText(), 'A diary');
      assert.equal(server['Bearer fake-A'][day].content, 'Written elsewhere');
      await click('.review-recovery button');
      await one('.review-recovery').waitFor({ state: 'detached' });
      assert.match(comparisons.at(-1), /Written elsewhere/);
      assert.deepEqual(server['Bearer fake-A'][day], { content: 'A diary', version: 2 });
    }
    await page.waitForFunction(() => document.querySelector('.review-textarea')?.value === 'A diary');
    assert.deepEqual(reviews().map(w => w.body.version), offline ? [...Array(attemptsBeforeRecovery).fill(0), 0, 0, 1] : [0]);
    assert.ok(reviews().every(w => w.auth === 'Bearer fake-A'));
    assert.equal(writes.some(w => w.pathname.startsWith('/api/plans')), false);
    assert.deepEqual(errors, []);
  });
}
