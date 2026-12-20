const { test } = require('node:test');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

async function session(t) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH });
  t.after(() => browser.close());
  const p = await browser.newPage({ serviceWorkers: 'block' });
  const errors = [];
  p.on('pageerror', err => errors.push(err.message));
  t.after(() => assert.deepEqual(errors, []));
  await p.route('**/*', route => route.request().url() === 'https://focus.invalid/'
    ? route.fulfill({ path: path.resolve(__dirname, '../../../plugins/focus-bay/web/index.html') })
    : route.abort());
  await p.addInitScript(() => {
    const now = Date.now();
    window.elapsed = 0;
    Date.now = () => now + window.elapsed;
    const tasks = new Map();
    let id = 0;
    window.setInterval = (fn, delay) => { tasks.set(++id, { fn, delay }); return id; };
    window.clearInterval = n => tasks.delete(n);
    window.count = () => tasks.size;
    window.stops = 0;
    window.frame = async (seconds, phone) => {
      window.phone = phone;
      window.elapsed = seconds * 1000;
      for (const task of tasks.values()) if (task.delay < 500) await task.fn();
    };
    window.fetch = async url => Response.json(url === 'healthz' ? { ok: true } : {
      boxes: window.phone ? [{ label: 'phone', conf: 0.9, x: 0, y: 0, w: 0.5, h: 0.5 }] : [], inference_ms: 30,
    });
    Object.defineProperty(navigator, 'mediaDevices', { value: {
      getUserMedia: async ({ audio }) => {
        if (audio) throw new Error('Unexpected audio');
        return { getTracks: () => [{ stop() { window.stops++; } }] };
      },
    } });
    Object.defineProperties(HTMLVideoElement.prototype, {
      srcObject: { writable: true }, readyState: { value: 4 },
      videoWidth: { value: 32 }, videoHeight: { value: 32 },
      play: { value: async () => {} },
    });
    CanvasRenderingContext2D.prototype.drawImage = () => {};
  });
  p.setDefaultTimeout(6000);
  await p.goto('https://focus.invalid/');
  await p.click('#camBtn');
  await p.click('#startBtn');
  return p;
}

test('Focus Bay freezes a manual pause, ignores clean frames, and releases camera and timers', async t => {
  const p = await session(t);
  await p.evaluate(() => window.frame(5, false));
  await p.click('#pauseBtn');
  await p.evaluate(() => window.frame(9, false));
  assert.equal(await p.textContent('#pauseBtn'), '继续');
  assert.equal(await p.textContent('#clock'), '00:05');
  assert.equal(await p.textContent('#statBest'), '5s');
  await p.click('#endBtn');
  assert.deepEqual(await p.evaluate(() => [window.stops, window.count(), document.querySelector('video').srcObject === null]), [1, 0, true]);
  const [history] = await p.evaluate(() => JSON.parse(localStorage['pl_focus_bay_history:standalone']));
  assert.deepEqual([history.focusMs, history.longestStreakMs, history.totalMs], [5000, 5000, 5000]);
  await p.click('#camBtn');
  await p.click('#startBtn');
  await p.click('#endBtn');
  assert.equal(await p.evaluate(() => window.stops), 2);
});

test('Focus Bay auto-resumes only detection pauses and starts a fresh streak', async t => {
  const p = await session(t);
  await p.evaluate(() => window.frame(3, true));
  assert.equal(await p.textContent('#pauseBtn'), '继续');
  await p.evaluate(() => window.frame(8, false));
  assert.equal(await p.textContent('#pauseBtn'), '暂停');
  await p.evaluate(() => window.frame(12, false));
  assert.equal(await p.textContent('#statFocus'), '7s');
  assert.equal(await p.textContent('#statBest'), '4s');
  assert.equal(await p.textContent('#statPickups'), '1');
  await p.click('#endBtn');
  assert.equal(await p.evaluate(() => window.count()), 0);
});

test('Focus Bay isolates old records and binds sessions across A, B, A and reload', async t => {
  const p = await session(t);
  await p.click('#endBtn');
  await p.evaluate(() => {
    localStorage.pl_focus_bay_history = localStorage['pl_focus_bay_history:standalone'];
  });
  async function show(owner) {
    await p.goto('https://focus.invalid/#pl-scope=' + owner.repeat(64));
    await p.reload();
    return p.textContent('#histMeta');
  }
  assert.equal(await show('a'), '');
  assert.equal(await p.isVisible('#legacy'), true);
  await p.click('#camBtn');
  await p.click('#startBtn');
  await p.evaluate(() => window.frame(5, false));
  await p.click('#endBtn');
  assert.equal(await show('b'), '');
  assert.equal(await show('a'), '1 条');
  p.once('dialog', d => d.accept());
  await p.click('#clearLegacy');
  assert.equal(await p.evaluate(() => localStorage.getItem('pl_focus_bay_history')), null);
  assert.equal(await show('a'), '1 条');
});
