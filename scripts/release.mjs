#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { recordAndroidBuild, recordMacBuild, root, verifyArtifact, verifyReleaseTree } from './release-integrity.mjs';

const [command = 'verify', ...args] = process.argv.slice(2);

function release() {
  if (command === 'verify' || command === 'web') {
    const source = verifyReleaseTree({ allowDirty: process.env.RELEASE_ALLOW_DIRTY === '1' });
    console.log(JSON.stringify(source, null, 2));
    if (command === 'web') {
      for (const task of ['build:shared', 'build:web']) {
        execFileSync('npm', ['run', task], { cwd: root, stdio: 'inherit' });
      }
    }
  } else if (command === 'manifest') {
    if (!args[0] || !args[1]) throw new Error('usage: release.mjs manifest <40-char-commit> <artifact-dir>');
    execFileSync(process.execPath, [resolve(root, 'scripts/generate-release-manifest.mjs'), ...args], {
      cwd: root, stdio: 'inherit',
    });
  } else if (command === 'begin') {
    console.log(verifyReleaseTree().commit);
  } else if (command === 'record-android' || command === 'record-macos') {
    if (!args[0]) throw new Error('missing commit captured at build start');
    const source = verifyReleaseTree({ expectedCommit: args[0] });
    if (command === 'record-android') recordAndroidBuild(source);
    else recordMacBuild(source, args[1]);
  } else if (command === 'check' && args.length) {
    const source = verifyReleaseTree({ allowPublicManifest: true });
    for (const file of args) verifyArtifact(resolve(file), source);
  } else {
    throw new Error('usage: release.mjs verify|web|manifest <commit> <artifact-dir>|begin|record-android|record-macos|check');
  }
}

try {
  release();
} catch (error) {
  console.error(`release: ${error.message}`);
  process.exitCode = 1;
}
