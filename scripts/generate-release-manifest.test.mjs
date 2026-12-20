import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const version = readJson(join(root, 'package.json')).version;
const versionCode = Number(readFileSync(join(root, 'apps/web/android/app/build.gradle'), 'utf8').match(/versionCode\s+(\d+)/)[1]);
const commit = 'a'.repeat(40);
const stale = 'b'.repeat(40);
const arm = `PlainList-${version}-macos-arm64.dmg`;
const intel = `PlainList-${version}-macos-x64.dmg`;
const apk = `PlainList-${version}-android.apk`;

// Exercise both CLIs without touching a developer's repository, packages or signing tools.
function fixture(t, names = [arm, intel, apk]) {
  const cwd = mkdtempSync(join(tmpdir(), 'plainlist-manifest-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const dir = join(cwd, 'files $(echo test)');
  mkdirSync(dir);
  for (const name of [
    'scripts/generate-release-manifest.mjs', 'scripts/release.mjs', 'scripts/release-integrity.mjs',
    'scripts/package-release-source.sh',
    'package.json', 'apps/api/package.json', 'apps/web/package.json', 'apps/web/android/app/build.gradle',
    'apps/web/electron-builder.yml', 'apps/web/public/download/index.html',
    'apps/web/scripts/build-dmg.sh', 'apps/web/scripts/build-desktop-release.sh', 'apps/web/scripts/build-android-release.sh',
  ]) {
    mkdirSync(dirname(join(cwd, name)), { recursive: true });
    copyFileSync(join(root, name), join(cwd, name));
  }
  writeFileSync(join(cwd, 'git'), [
    '#!/bin/sh', 'case "$1" in', `  rev-parse) echo ${commit} ;;`, '  status) echo "$TEST_STATUS" ;;',
    `  archive) [ "$2" = "--format=tar.gz" ] && [ "$3" = "${commit}" ] && tar -czf - package.json ;;`,
    '  *) exit 2 ;;', 'esac', '',
  ].join('\n'), { mode: 0o755 });
  for (const filename of names) {
    const content = `synthetic ${filename}\n`;
    writeFileSync(join(dir, filename), content);
    writeFileSync(join(dir, filename + '.build.json'), JSON.stringify({
      filename, commit, version, size: Buffer.byteLength(content),
      sha256: createHash('sha256').update(content).digest('hex'),
      ...(filename === apk
        ? { platform: 'android', arch: 'universal', versionCode }
        : { platform: 'macos', arch: filename.includes('arm64') ? 'arm64' : 'x64' }),
    }));
  }
  function run(args, env = {}) {
    return spawnSync(process.execPath, args, {
      cwd, encoding: 'utf8', env: { PATH: cwd + ':' + process.env.PATH, ...env },
    });
  }
  const output = join(dir, 'latest.json');
  function reject(args, reason, env) {
    const result = run(args, env);
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, reason);
    assert.equal(existsSync(output), false);
    assert.equal(existsSync(join(dir, 'SHA256SUMS.txt')), false);
  }
  return { cwd, dir, output, run, reject, direct: ['scripts/generate-release-manifest.mjs', commit, dir] };
}

test('release manifest binds both macOS architectures, Android and optional ZIP to the same source', (t) => {
  const zip = arm.replace('.dmg', '.zip');
  const { dir, output, run } = fixture(t, [arm, intel, apk, zip]);
  const result = run(['scripts/release.mjs', 'manifest', commit, dir]);
  assert.equal(result.status, 0, result.stderr);
  const manifest = readJson(output);
  assert.equal(manifest.version, version);
  assert.equal(manifest.commit, commit);
  assert.equal(manifest.artifacts.length, 4);
  const sums = readFileSync(join(dir, 'SHA256SUMS.txt'), 'utf8');
  for (const item of manifest.artifacts) {
    assert.equal(item.sha256, createHash('sha256').update(readFileSync(join(dir, item.filename))).digest('hex'));
    assert.ok(sums.includes(`${item.sha256}  ${item.filename}\n`));
    assert.equal(item.url, `https://github.com/rainhuang0220/PlainList/releases/download/v${version}/${item.filename}`);
    assert.equal(item.mirrorUrl, `https://plainlist.space/downloads/${item.filename}`);
  }
});

test('an incomplete or mixed release cannot produce a manifest', (t) => {
  const missing = fixture(t, [arm, intel]);
  missing.reject(missing.direct, /missing Android/);
  const mixed = fixture(t, [arm, intel, apk, 'PlainList-1.0.0-android.apk']);
  mixed.reject(mixed.direct, /version mismatch/);
});

test('neither manifest command accepts a different commit or dirty source even with local overrides', (t) => {
  const { dir, direct, reject } = fixture(t);
  for (const prefix of [[direct[0]], ['scripts/release.mjs', 'manifest']]) {
    reject([...prefix, stale, dir], /HEAD/);
    reject([...prefix, commit, dir], /dirty/, { RELEASE_ALLOW_DIRTY: '1', TEST_STATUS: ' M src/index.ts' });
  }
});

test('direct generator verifies cross-platform release versions and overrides', (t) => {
  const { cwd, direct, reject } = fixture(t);
  reject(direct, /PLAINLIST_VERSION/, { PLAINLIST_VERSION: '2.4.0' });
  for (const name of ['api', 'web']) {
    const file = join(cwd, 'apps', name, 'package.json');
    const original = readFileSync(file);
    writeFileSync(file, '{"version":"9.9.9"}');
    reject(direct, new RegExp(name + ' version'));
    writeFileSync(file, original);
  }
  writeFileSync(join(cwd, 'apps/web/android/app/build.gradle'), 'versionCode 30000\nversionName "1.0.0"');
  reject(direct, /android versionName/);
});

test('missing, malformed and inconsistent build receipts and changed binaries stop publication', (t) => {
  const { dir, direct, reject } = fixture(t);
  const binary = join(dir, apk);
  const receipt = binary + '.build.json';
  const info = readJson(receipt);
  rmSync(receipt);
  reject(direct, /build.json/);
  writeFileSync(receipt, '{');
  reject(direct, /build.json/);
  for (const delta of [{ commit: stale }, { versionCode: versionCode + 1 }, { arch: 'arm64' }]) {
    writeFileSync(receipt, JSON.stringify({ ...info, ...delta }));
    reject(direct, /receipt mismatch/);
  }
  writeFileSync(receipt, JSON.stringify(info));
  writeFileSync(binary, 'x'.repeat(info.size));
  reject(direct, /sha256/);
  writeFileSync(binary, '');
  reject(direct, /empty/);
  rmSync(binary);
  symlinkSync(join(dir, arm), binary);
  reject(direct, /regular file/);
});

test('Android build receipt requires the requested revision, Gradle release metadata and an identical APK', (t) => {
  const { cwd, run, reject } = fixture(t);
  const dir = join(cwd, 'apps/web/android/app/build/outputs/apk/release');
  const target = join(cwd, 'apps/web/.android-release', apk);
  const args = ['scripts/release.mjs', 'record-android', commit];
  mkdirSync(dir, { recursive: true });
  mkdirSync(dirname(target));
  const metadata = {
    applicationId: 'com.plainlist.app', variantName: 'release',
    elements: [{ outputFile: 'app-release.apk', filters: [], versionName: version, versionCode }],
  };
  const build = ['scripts/release.mjs', 'begin'];
  assert.equal(run(build).stdout.trim(), commit);
  reject(build, /dirty/, { RELEASE_ALLOW_DIRTY: '1', TEST_STATUS: '?? modified' });
  reject([...args.slice(0, 2), stale], /HEAD/);
  writeFileSync(join(dir, 'output-metadata.json'), JSON.stringify({ ...metadata, variantName: 'debug' }));
  reject(args, /Gradle APK metadata mismatch/);
  writeFileSync(join(dir, 'output-metadata.json'), JSON.stringify(metadata));
  writeFileSync(join(dir, 'app-release.apk'), 'built');
  writeFileSync(target, 'old');
  reject(args, /differs from Gradle/);
  assert.equal(existsSync(target + '.build.json'), false);
  writeFileSync(target, 'built');
  const result = run(args);
  assert.equal(result.status, 0, result.stderr);
  const receipt = readJson(target + '.build.json');
  assert.equal(receipt.commit, commit);
  assert.equal(receipt.versionCode, versionCode);
  assert.equal(run(['scripts/release.mjs', 'check', target]).status, 0);
  writeFileSync(target, 'other');
  reject(['scripts/release.mjs', 'check', target], /sha256/);
});

test('release shell entry points gate builds and uploads before contacting the remote', () => {
  for (const platform of ['android', 'desktop']) {
    const build = readFileSync(join(root, `apps/web/scripts/build-${platform}-release.sh`), 'utf8');
    const target = platform === 'android' ? 'android' : 'macos';
    assert.match(build, /release\.mjs" begin/);
    assert.ok(build.includes(`record-${target} "$BUILD_COMMIT"`));
    const mirror = readFileSync(join(root, `apps/web/scripts/deploy-${target === 'android' ? 'android' : 'dmg'}.sh`), 'utf8');
    assert.match(mirror, /release\.mjs" check/);
    assert.ok(mirror.indexOf('release.mjs" check') < mirror.indexOf('\nssh '));
  }
});

test('source archive includes only the verified Git revision and excludes local signing files', (t) => {
  const { cwd, dir } = fixture(t);
  const output = join(dir, 'source.tar.gz');
  mkdirSync(join(cwd, 'apps/web/android-signing'));
  writeFileSync(join(cwd, 'apps/web/android-signing/keystore.properties'), 'dummy');
  const result = spawnSync('bash', ['scripts/package-release-source.sh', output], {
    cwd, encoding: 'utf8', env: { PATH: cwd + ':' + process.env.PATH, COPYFILE_DISABLE: '1' },
  });
  assert.equal(result.status, 0, result.stderr);
  const listing = spawnSync('tar', ['-tzf', output], { encoding: 'utf8' });
  assert.equal(listing.status, 0, listing.stderr);
  assert.match(listing.stdout, /package\.json/);
  assert.doesNotMatch(listing.stdout, /keystore|\.build\.json/);
});
