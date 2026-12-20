/**
 * FishTime local foreground-app monitor for Electron (macOS / fallback).
 *
 * Polls the frontmost app (lsappinfo on macOS), accumulates per-day seconds
 * in userData, and serves the existing FishTime UI + compatible /api/* JSON.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

const DEFAULT_PORT = 18765;
const LOCAL_CAPABILITIES = Object.freeze({
  mode: 'local', whitelist: 'account', limits: 'display-minutes', aiReports: false, icons: false,
});
const TICK_MS = 3000;
const FLUSH_MS = 10_000;

/** Apps we never count (self + system chrome). */
const IGNORE = new Set([
  'PlainList',
  'loginwindow',
  'ScreenSaverEngine',
  'Notification Center',
  'Control Center',
  'SystemUIServer',
  'Window Server',
  'Dock',
  'Spotlight',
]);

function todayKey(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function weekKeys() {
  const keys = [];
  const d = new Date();
  for (let i = 0; i < 7; i++) {
    const x = new Date(d);
    x.setDate(d.getDate() - i);
    keys.push(todayKey(x));
  }
  return keys;
}

async function getFrontmostAppMac() {
  try {
    const { stdout: front } = await execFileAsync('lsappinfo', ['front'], {
      timeout: 2000,
    });
    const frontId = (front || '').trim();
    if (!frontId) return null;
    const { stdout: info } = await execFileAsync(
      'lsappinfo',
      ['info', '-only', 'name', frontId],
      { timeout: 2000 },
    );
    const m = /"(?:LSDisplay)?Name"\s*=\s*"([^"]+)"/.exec(info || '');
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

async function getFrontmostApp() {
  if (process.platform === 'darwin') return getFrontmostAppMac();
  return null;
}

async function createUsageStore(dir, days) {
  async function read(key) {
    try {
      const value = JSON.parse(await fs.promises.readFile(path.join(dir, key + '.json'), 'utf8'));
      if (value && typeof value === 'object' && !Array.isArray(value)) return value;
      throw new Error('Invalid local FishTime data');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return {};
    }
  }
  const settings = await read('settings');
  const state = {
    days: Object.fromEntries(await Promise.all(days.map(async key => [key, await read(key)]))),
    whitelist: Array.isArray(settings.whitelist) ? settings.whitelist : [],
    limits: settings.limits || {},
  };
  const changed = new Set();
  let writes = Promise.resolve();
  function flush() {
    writes = writes.catch(() => {}).then(async () => {
      if (!changed.size) return;
      await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
      for (const key of [...changed]) {
        const file = path.join(dir, key + '.json');
        changed.delete(key);
        try {
          const { whitelist, limits } = state;
          const data = key === 'settings' ? { whitelist, limits } : state.days[key];
          await fs.promises.writeFile(file + '.tmp', JSON.stringify(data), { mode: 0o600 });
          await fs.promises.rename(file + '.tmp', file);
        } catch (error) {
          changed.add(key);
          throw error;
        }
      }
    });
    return writes;
  }
  // Older embedded dashboards saved credentials that local mode could never
  // use. Strip only this account's obsolete fields via the same atomic writer.
  if (Object.hasOwn(settings, 'aiConfig')) {
    changed.add('settings');
    await flush();
  }
  return { state, flush, dirty: key => changed.add(key) };
}

function createSampler(sample, accept) {
  let active = false;
  let generation = 0;
  let busy = false;
  let previous;
  return {
    pause() { generation++; active = false; },
    resume() { previous = Date.now(); active = true; },
    async tick() {
      if (busy || !active) return;
      busy = true;
      const revision = generation;
      const now = Date.now();
      const seconds = Math.min(TICK_MS / 1000, Math.max(0, Math.round((now - previous) / 1000)));
      previous = now;
      try {
        const name = await sample();
        if (active && generation === revision) accept(name, seconds);
      } finally {
        busy = false;
      }
    },
  };
}

function contentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return (
    {
      '.html': 'text/html; charset=utf-8',
      '.js': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.json': 'application/json',
      '.svg': 'image/svg+xml',
      '.png': 'image/png',
      '.ico': 'image/x-icon',
      '.woff': 'font/woff',
      '.woff2': 'font/woff2',
    }[ext] || 'application/octet-stream'
  );
}

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Access-Control-Allow-Origin': 'null',
    'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store',
  });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

/**
 * @param {{ userDataPath: string, staticDir: string, port?: number }} opts
 */
async function startFishTimeLocal(opts) {
  const port = opts.port || DEFAULT_PORT;
  const staticDir = opts.staticDir;
  const { state, dirty, flush } = await createUsageStore(opts.userDataPath, weekKeys());
  let currentApp = null;
  let stopped = false;
  let tickTimer = null;
  let flushTimer = null;
  let server = null;

  function ensureDay(day) {
    if (!state.days[day] || typeof state.days[day] !== 'object') {
      state.days[day] = {};
    }
    return state.days[day];
  }

  const sampler = createSampler(getFrontmostApp, (name, seconds) => {
    currentApp = name;
    if (!name || !seconds || IGNORE.has(name) || state.whitelist.includes(name)) return;
    const key = todayKey();
    const day = ensureDay(key);
    day[name] = (Number(day[name]) || 0) + seconds;
    dirty(key);
  });

  function usageList(dayMap) {
    return Object.entries(dayMap || {})
      .map(([name, duration]) => ({ name, duration: Number(duration) || 0 }))
      .filter((x) => x.duration > 0)
      .sort((a, b) => b.duration - a.duration);
  }

  function aggregateDays(keys) {
    const agg = {};
    for (const k of keys) {
      const day = state.days[k] || {};
      for (const [name, secs] of Object.entries(day)) {
        agg[name] = (agg[name] || 0) + (Number(secs) || 0);
      }
    }
    return usageList(agg);
  }

  async function handleApi(req, res, urlPath) {
    const method = req.method || 'GET';

    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': 'null',
        'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      res.end();
      return;
    }

    if (urlPath === '/api/status' && method === 'GET') {
      sendJson(res, 200, {
        current_app: [currentApp, null, null],
        configured: true,
        capabilities: LOCAL_CAPABILITIES,
      });
      return;
    }

    if (urlPath === '/api/today' && method === 'GET') {
      sendJson(res, 200, usageList(ensureDay(todayKey())));
      return;
    }

    if (urlPath === '/api/week' && method === 'GET') {
      sendJson(res, 200, aggregateDays(weekKeys()));
      return;
    }

    if (urlPath === '/api/processes' && method === 'GET') {
      const names = new Set();
      for (const k of weekKeys()) {
        for (const n of Object.keys(state.days[k] || {})) names.add(n);
      }
      if (currentApp) names.add(currentApp);
      sendJson(res, 200, [...names].sort());
      return;
    }

    if (urlPath.startsWith('/api/icon/') && method === 'GET') {
      const appName = decodeURIComponent(urlPath.slice('/api/icon/'.length));
      sendJson(res, 200, { image: null, name: appName });
      return;
    }

    if (urlPath === '/api/whitelist' && method === 'GET') {
      sendJson(res, 200, state.whitelist);
      return;
    }

    if (urlPath === '/api/whitelist' && method === 'POST') {
      const body = await readBody(req);
      if (stopped) return;
      const item = body.item;
      if (item && !state.whitelist.includes(item)) {
        state.whitelist.push(item);
        dirty('settings');
        await flush();
      }
      sendJson(res, 200, state.whitelist);
      return;
    }

    if (urlPath === '/api/whitelist' && method === 'DELETE') {
      const body = await readBody(req);
      if (stopped) return;
      const item = body.item;
      state.whitelist = state.whitelist.filter((x) => x !== item);
      dirty('settings');
      await flush();
      sendJson(res, 200, state.whitelist);
      return;
    }

    if (urlPath === '/api/limits' && method === 'GET') {
      sendJson(res, 200, state.limits);
      return;
    }

    if (urlPath === '/api/limits' && method === 'POST') {
      const body = await readBody(req);
      if (stopped) return;
      state.limits = body && typeof body === 'object' ? body : {};
      dirty('settings');
      await flush();
      sendJson(res, 200, state.limits);
      return;
    }

    sendJson(res, 404, { error: 'not found' });
  }

  function serveStatic(req, res, urlPath) {
    let rel = urlPath === '/' ? '/index.html' : urlPath;
    // strip query
    rel = rel.split('?')[0];
    const filePath = path.normalize(path.join(staticDir, rel));
    if (!filePath.startsWith(staticDir)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      // SPA fallback
      const indexHtml = path.join(staticDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        fs.createReadStream(indexHtml).pipe(res);
        return;
      }
      res.writeHead(404);
      res.end('FishTime UI missing');
      return;
    }
    res.writeHead(200, { 'Content-Type': contentType(filePath) });
    fs.createReadStream(filePath).pipe(res);
  }

  server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url || '/', `http://127.0.0.1:${port}`);
      if (stopped || req.headers.host !== u.host ||
          (req.headers.origin && req.headers.origin !== u.origin &&
            !(req.headers.origin === 'null' && req.method === 'GET' && u.pathname === '/api/status'))) {
        res.writeHead(403);
        res.end();
        return;
      }
      if (u.pathname.startsWith('/api/')) {
        await handleApi(req, res, u.pathname);
        return;
      }
      serveStatic(req, res, u.pathname);
    } catch (e) {
      console.error('[fishtime-local] request error:', e);
      sendJson(res, 500, { error: String(e && e.message ? e.message : e) });
    }
  });

  const baseUrl = `http://127.0.0.1:${port}/`;

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const save = () => flush().catch(() => console.error('[fishtime] unable to save usage'));
      const pause = () => {
        sampler.pause();
        currentApp = null;
        clearInterval(tickTimer);
        clearInterval(flushTimer);
        tickTimer = flushTimer = null;
        void save();
      };
      resolve({
        port, baseUrl, pause,
        resume() {
          if (tickTimer || stopped) return;
          sampler.resume();
          tickTimer = setInterval(() => sampler.tick().catch(() => {}), TICK_MS);
          flushTimer = setInterval(save, FLUSH_MS);
        },
        async stop() {
          stopped = true;
          pause();
          await new Promise(done => {
            server.close(done);
            server.closeAllConnections?.();
          });
          await flush();
        },
      });
    });
  });
}

module.exports = { LOCAL_CAPABILITIES, startFishTimeLocal, DEFAULT_PORT, createUsageStore, createSampler };
