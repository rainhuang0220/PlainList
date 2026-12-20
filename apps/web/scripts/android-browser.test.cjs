const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./p1-browser-fixture.cjs');

test('compact login clears secrets when switching panels and provides both input modes', async t => {
  const page = await setup(t, () => {}, { width: 320, signedIn: false });
  await page.locator('.ag-submit').waitFor();
  const secret = page.locator('input[autocomplete=current-password]');
  await secret.fill('test value');
  await page.locator('.ag-eye').first().tap();
  assert.equal(await secret.getAttribute('type'), 'text');
  await page.locator('.ag-tab').last().tap();
  assert.deepEqual(await page.locator('input[autocomplete=new-password]').evaluateAll(nodes => nodes.map(n => [n.type, n.value])), [['password', ''], ['password', '']]);
  await page.locator('.ag-link').last().tap();
  await page.locator('#auth-terminal').waitFor();
  await page.locator('.term-graphic').tap();
  assert.equal(await secret.inputValue(), '');
});

test('320px nav retains accessible actions, hash, focus and history with long names', async t => {
  const page = await setup(t, path => {
    if (path === '/auth/me') return { json: { userId: 1, username: 'longusername12345678' } };
    if (path === '/marketplace/my-plugins') return { json: [
      { pluginId: 'theme-pack', enabled: true }, { pluginId: 'test', enabled: true },
    ] };
    if (path === '/marketplace/search') return { json: { plugins: [{ id: 'test', name: '超长插件名称'.repeat(10), category: 'widget' }] } };
  }, { width: 320 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('#s2').waitFor();
  const sizes = await page.locator('.nav-links a').evaluateAll(nodes => nodes.map(node => {
    const r = node.getBoundingClientRect();
    return [r.width, r.height, r.left, r.right];
  }));
  assert.equal(sizes.length, 5);
  for (const [w, h, left, right] of sizes) assert.ok(w >= 44 && h >= 44 && left >= 0 && right <= 320, JSON.stringify(sizes));
  await page.locator('a[href="#s2"]').tap();
  await page.waitForURL('**/#s2');
  await page.waitForFunction(() => document.activeElement?.closest('#s2'));
  assert.equal(await page.locator('a[href="#s2"]').getAttribute('aria-current'), 'location');
  await page.locator('a[href="#s5"]').tap();
  await page.waitForURL('**/#s5');
  await page.goBack();
  await page.waitForURL('**/#s2');
  await page.waitForFunction(() => document.activeElement?.closest('#s2'));
  assert.equal(await page.locator('.app-nav').evaluate(el => el.scrollWidth <= el.clientWidth), true);
  await page.locator('.user-menu-trigger').tap();
  await page.locator('.user-menu-item').nth(2).tap();
  await page.waitForFunction(() => document.activeElement?.closest('.us-modal'));
  await page.keyboard.press('Escape');
  await page.locator('.us-modal').waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.activeElement?.classList.contains('user-menu-trigger'));
});

test('Android bridge chooses the native download route before mounting; plugin failure still hides splash', async t => {
  const p = await setup(t, () => {}, { android: true, signedIn: false, width: 360 });
  assert.equal(await p.locator('.auth-download').getAttribute('href'), 'https://plainlist.space/download?client=android');
  await p.waitForFunction(() => window.calls.includes('SplashScreen.hide'));
  assert.ok(!(await p.locator('meta[name=viewport]').getAttribute('content')).includes('user-scalable=no'));
});

test('Android skips marketplace, defers notification permission, handles keyboard resize and back in order', async t => {
  const paths = [];
  const p = await setup(t, name => { paths.push(name); }, { android: true, width: 360 });
  await p.locator('#s2 .day-primary').waitFor();
  assert.equal(await p.locator('#nav-marketplace').count(), 0);
  assert.ok(!paths.includes('/marketplace/search') && !paths.includes('/marketplace/my-plugins'));
  assert.equal(await p.evaluate(() => window.calls.includes('LocalNotifications.requestPermissions')), false);
  await p.locator('.user-menu-trigger').tap();
  await p.locator('.user-menu-item').nth(2).tap();
  await p.getByRole('button', { name: '开启提醒' }).tap();
  await p.getByRole('button', { name: '关闭提醒' }).waitFor();
  assert.equal(await p.evaluate(() => window.calls.filter(c => c === 'LocalNotifications.requestPermissions').length), 1);
  await p.evaluate(() => window.fire('keyboardWillShow', { keyboardHeight: 314 }));
  const inset = () => p.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--pl-keyboard-inset')));
  await p.waitForFunction(() => document.documentElement.style.getPropertyValue('--pl-keyboard-inset') === '314px');
  await p.setViewportSize({ width: 360, height: 530 });
  await p.waitForFunction(() => document.documentElement.style.getPropertyValue('--pl-keyboard-inset') === '0px');
  assert.equal(await inset(), 0);
  await p.evaluate(() => window.fire('keyboardWillHide'));
  await p.setViewportSize({ width: 360, height: 844 });
  await p.evaluate(() => window.fire('backButton'));
  await p.locator('.us-modal').waitFor({ state: 'detached' });
  assert.equal(await p.evaluate(() => window.calls.includes('App.minimizeApp')), false);
  await p.locator('a[href="#s2"]').tap();
  await p.evaluate(() => window.fire('backButton'));
  await p.waitForURL('https://app.invalid/');
  await p.evaluate(() => window.fire('backButton'));
  await p.waitForFunction(() => window.calls.includes('App.minimizeApp'));
});

test('missing Android package has an explanation and alternate download route', async t => {
  const p = await setup(t, () => {}, { width: 360, signedIn: false });
  await p.route('**/releases/latest.json', route => route.fulfill({ json: {
    artifacts: [], version: '3.0.0', githubRelease: 'https://github.com/rainhuang0220/PlainList/releases',
  } }));
  await p.goto('https://app.invalid/download/index.html?client=android');
  const card = p.locator('#grid .card').filter({ hasText: 'Android' });
  await card.getByText(/暂无|暂未/).waitFor();
  assert.match(await card.getByRole('link').first().getAttribute('href'), /^https:\/\/github.com\//);
});

test('mobile landing defers history assets and restores the manually scrolled day from the week view', async t => {
  const assets = [];
  const p = await setup(t, () => {}, { android: true, width: 360, assets });
  await p.emulateMedia({ reducedMotion: 'reduce' });
  await p.locator('#s2 .day-primary').waitFor();
  await p.locator('#s1').waitFor();
  const historyAssets = () => assets.filter(n => /\/(WeekSection|TrackerSection|CalendarSection|RoomEnvironment)-.*\.js/.test(n));
  assert.deepEqual(historyAssets(), []);
  await p.locator('#s2').evaluate(el => window.scrollTo(0, el.offsetTop + 110));
  await p.locator('a[href="#s2"][aria-current]').waitFor();
  const offset = () => p.locator('#s2').evaluate(el => el.getBoundingClientRect().top);
  const initial = await offset();
  await p.locator('a[href="#s3"]').tap();
  await p.waitForFunction(() => document.activeElement?.closest('#s3'));
  assert.ok((historyAssets()).some(n => n.includes('WeekSection-')));
  await p.evaluate(() => window.fire('backButton'));
  await p.waitForURL('**/#s2');
  await p.waitForFunction(() => document.activeElement?.closest('#s2'));
  assert.ok(Math.abs(await offset() - initial) < 2);
});
