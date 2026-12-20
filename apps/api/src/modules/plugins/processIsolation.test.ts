import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';

const root = resolve(__dirname, '../../../../..');
const scripts = [
  'scripts/dev-reset.sh',
  'plugins/focus-bay/start.sh',
  'apps/web/scripts/macos-install.command',
  'apps/web/scripts/download-page/install.sh',
];

it.each(scripts)('%s must never signal existing processes', file => {
  const source = readFileSync(join(root, file), 'utf8');
  expect(source).not.toMatch(/\b(?:pkill|killall|kill)\b/);
});

it.each(scripts.slice(0, 2))('%s exits before setup when the port is busy', file => {
  // No real ports, PATH utilities, seed, package manager, or widget process.
  const dir = mkdtempSync(join(tmpdir(), 'pl-busy-'));
  try {
    const path = join(root, file);
    expect(readFileSync(path, 'utf8')).not.toMatch(/\b(?:pkill|killall|kill)\b/);
    writeFileSync(join(dir, 'lsof'), '#!/bin/sh\nexit 0\n');
    writeFileSync(join(dir, 'dirname'), '#!/bin/sh\necho .\n');
    for (const name of ['lsof', 'dirname']) chmodSync(join(dir, name), 0o755);
    const run = spawnSync('/bin/bash', [path], { encoding: 'utf8', cwd: dir, env: { PATH: dir } });
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/busy|in use/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
