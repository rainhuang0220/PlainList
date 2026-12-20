const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { LOCAL_CAPABILITIES } = require('../electron/fishtime-local.cjs');

// Both builds run against an intercepted origin. No app sampling, listeners or live services.
async function dashboard(t, web = false, capabilities = LOCAL_CAPABILITIES) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 700 }, hasTouch: true, serviceWorkers: 'block' });
  const dir = web ? process.env.FISHTIME_WEB_DIST : path.resolve(__dirname, '../electron/fishtime-web');
  const prefix = web ? '/widget/fishtime/' : '/';
  const calls = [], errors = [];
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.clock.install();
  await page.addInitScript(() => {
    window.setVisibility = hidden => {
      Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    };
  });
  await page.route('**/*', route => {
    const req = route.request();
    const { origin, pathname } = new URL(req.url());
    if (origin !== 'https://fish.invalid' || !pathname.startsWith(prefix)) return route.abort();
    const name = pathname.slice(prefix.length);
    if (!name.startsWith('api/')) {
      const asset = path.resolve(dir, name || 'index.html');
      return asset.startsWith(dir + path.sep) ? route.fulfill({ path: asset }) : route.abort();
    }
    calls.push(name);
    const replies = {
      'api/status': { current_app: ['Editor', null, null], configured: true, capabilities },
      'api/today': [{ name: 'Editor', duration: 720 }, { name: 'Reader', duration: 10 }],
      'api/whitelist': ['Browser'], 'api/limits': { Editor: 12 }, 'api/processes': ['Editor'],
      'api/ai-config': {}, 'api/icons': { Editor: null, Reader: null }, 'api/report/ai': { content: 'Demo' },
    };
    return route.fulfill({ json: replies[name] || { image: null } });
  });
  await page.goto('https://fish.invalid' + prefix);
  await page.locator('.list-card').getByText('Editor').waitFor();
  return { page, calls };
}

test('local FishTime retains the chart, language switch and scoped settings without AI or icon calls', async t => {
  const { page, calls } = await dashboard(t);
  await page.locator('.chart canvas').waitFor();
  assert.equal(await page.locator('.actions button').count(), 2);
  await page.locator('.list-card').getByText('已达限额').waitFor();
  await page.getByRole('button', { name: '设置' }).tap();
  const dialog = page.getByRole('dialog');
  assert.match(await dialog.innerText(), /本机.*当前账号/);
  assert.equal(await dialog.locator('input[type=password]').count(), 0);
  await dialog.getByRole('tab', { name: '应用限额' }).tap();
  assert.match(await dialog.innerText(), /分钟.*面板/);
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth));
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'English' }).tap();
  await page.getByRole('button', { name: 'Settings' }).waitFor();
  assert.ok(!calls.some(name => /ai-config|report|icon/.test(name)));
});

test('FishTime polling pauses in the background and resumes once on return', async t => {
  const { page, calls } = await dashboard(t);
  const polls = () => calls.filter(name => /today|status/.test(name)).length;
  await page.evaluate(() => window.setVisibility(true));
  const start = polls();
  await page.clock.fastForward(30000);
  const resumed = page.waitForResponse(response => response.url().endsWith('api/today'));
  await page.evaluate(() => window.setVisibility(false));
  await resumed;
  assert.equal(polls(), start + 2);
});

// Run with FISHTIME_WEB_DIST pointing at the separate /widget/fishtime/ build.
if (process.env.FISHTIME_WEB_DIST) {
  for (const batch of [false, true]) {
    test('FishTime service mode preserves reports and caches icons, batch=' + batch, async t => {
      const { page, calls } = await dashboard(t, true, batch ? { icons: 'batch', aiReports: true } : null);
      await page.getByRole('button', { name: '设置' }).tap();
      await page.getByRole('tab', { name: 'AI 配置' }).tap();
      await page.getByRole('dialog').getByText(/AI 配置保存在服务端/).waitFor();
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: '智能报告' }).tap();
      await page.getByRole('button', { name: '生成报告' }).tap();
      await page.getByText('Demo').waitFor();
      const download = page.waitForEvent('download');
      await page.getByRole('button', { name: '下载图片' }).tap();
      const image = await download;
      assert.match(image.suggestedFilename(), /^FishTime-Report-.+\.png$/);
      assert.equal(await image.failure(), null);
      const second = page.waitForResponse(r => r.url().endsWith('api/today'));
      await page.clock.fastForward(6000);
      await second;
      assert.deepEqual(calls.filter(name => name.startsWith('api/icon')).sort(), batch ? ['api/icons'] : ['api/icon/Editor', 'api/icon/Reader']);
    });
  }
}
