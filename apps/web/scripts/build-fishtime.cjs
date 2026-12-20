/**
 * Build either host from an immutable upstream archive. Do not edit or start
 * the submodule, run its install scripts, or reuse a production data folder.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const pinned = '16e59703d2d30ca69202652f3601d41a8076ca01';
const root = path.resolve(__dirname, '../../..');
const [host = 'electron', source, destination] = process.argv.slice(2);
if (!['electron', 'web'].includes(host)) throw new Error('Expected electron or web');
const repo = path.resolve(source || path.join(root, 'data/widgets/fishtime'));
const target = path.resolve(destination || path.join(root, host === 'web'
  ? '.runtime/fishtime-web' : 'apps/web/electron/fishtime-web'));
const modules = path.join(repo, 'frontend', 'node_modules');
const git = (...args) => execFileSync('git', ['-C', repo, ...args]);
if (!fs.existsSync(modules) || git('rev-parse', 'HEAD').toString().trim() !== pinned) {
  throw new Error('Expected a prepared FishTime checkout at ' + pinned + ' with frontend/node_modules');
}
if (target === repo || target.startsWith(repo + path.sep)) throw new Error('Choose an output outside the source checkout');

const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'plainlist-fishtime-'));
const app = path.join(stage, 'frontend');
try {
  execFileSync('tar', ['-xf', '-'], { cwd: stage, input: git('archive', pinned, 'frontend') });
  // Normalize the upstream trailing spaces before applying the reviewable patch.
  const dashboard = path.join(app, 'src/components/Dashboard.vue');
  fs.writeFileSync(dashboard, fs.readFileSync(dashboard, 'utf8').replace(/[ \t]+$/gm, ''));
  execFileSync('git', ['apply', path.join(__dirname, 'fishtime/dashboard.patch')], { cwd: app });
  fs.copyFileSync(path.join(__dirname, 'fishtime/dashboard.js'), path.join(app, 'src/dashboard.js'));
  // Isolate Vite's caches and temporary configuration as well as its output.
  fs.cpSync(modules, path.join(app, 'node_modules'), { recursive: true, verbatimSymlinks: true });
  const base = host === 'web' ? '/widget/fishtime/' : '/';
  execFileSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--base', base], {
    cwd: app, stdio: 'inherit',
  });

  const output = path.join(app, 'dist');
  const previous = path.join(target, 'index.html');
  const prior = fs.existsSync(previous) ? fs.readFileSync(previous, 'utf8') : '';
  if (prior && !prior.includes('<title>FishTime</title>')) throw new Error('Not a FishTime output directory');
  fs.cpSync(output, target, { recursive: true });
  // Remove only superseded hashed entry files named by the old FishTime HTML.
  for (const [asset] of prior.matchAll(/assets\/index-[\w-]+\.(?:js|css)/g)) {
    if (!fs.existsSync(path.join(output, asset))) fs.rmSync(path.join(target, asset), { force: true });
  }
  console.log('FishTime', host, pinned, '→', target);
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}
