import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs';
import { resolve, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function readJson(rel) {
  return JSON.parse(readFileSync(resolve(root, rel), 'utf8'));
}

function readText(rel) {
  return readFileSync(resolve(root, rel), 'utf8');
}

function fail(message) {
  throw new Error(message);
}

function productVersion() {
  const version = readJson('package.json').version;
  if (!/^\d+\.\d+\.\d+$/.test(version)) fail(`invalid product version: ${version}`);
  if (process.env.PLAINLIST_VERSION && process.env.PLAINLIST_VERSION !== version) {
    fail(`PLAINLIST_VERSION must match ${version}`);
  }
  return version;
}

function git(...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

export function verifyReleaseTree({ expectedCommit, allowDirty = false, allowPublicManifest = false } = {}) {
  const version = productVersion();
  const web = readJson('apps/web/package.json').version;
  const api = readJson('apps/api/package.json').version;
  if (web !== version) fail(`web version ${web} != ${version}`);
  if (api !== version) fail(`api version ${api} != ${version}`);

  const gradle = readText('apps/web/android/app/build.gradle');
  const versionName = gradle.match(/^\s*versionName\s+"([^"]+)"/m)?.[1];
  const versionCode = Number(gradle.match(/^\s*versionCode\s+(\d+)/m)?.[1] || 0);
  if (versionName !== version) fail(`android versionName ${versionName} != ${version}`);
  if (!Number.isInteger(versionCode) || versionCode < 30000) {
    fail(`android versionCode ${versionCode} must be >= 30000`);
  }

  const dmg = readText('apps/web/scripts/build-dmg.sh');
  if (dmg.includes('PLAINLIST_VERSION:-2.4.0')) fail('build-dmg.sh still hardcodes 2.4.0');
  if (!dmg.includes('macos-${ARCH}')) fail('build-dmg.sh missing macos-arch filename');

  const android = readText('apps/web/scripts/build-android-release.sh');
  if (android.includes('PLAINLIST_VERSION:-2.4.0')) fail('build-android-release.sh still hardcodes 2.4.0');
  if (!android.includes('PlainList-${VERSION}-android.apk')) fail('android apk filename template mismatch');

  const builder = readText('apps/web/electron-builder.yml');
  if (!builder.includes('${productName}-${version}-macos-${arch}.${ext}')) {
    fail('electron-builder artifactName mismatch');
  }

  const desktop = readText('apps/web/scripts/build-desktop-release.sh');
  if (!desktop.includes('sign-adhoc.sh')) fail('desktop release does not ad-hoc sign the app bundle');
  if (!desktop.includes('verify-macos-app.sh')) fail('desktop release does not verify the macOS signature');

  const page = readText('apps/web/public/download/index.html');
  if (!page.includes('下载 PlainList')) fail('download page missing product title');
  if (!page.includes('/releases/latest.json')) fail('download page does not consume the manifest');
  if (page.includes('175.24.134.228')) fail('download page contains raw IP');

  const head = git('rev-parse', 'HEAD');
  if (!/^[0-9a-f]{40}$/.test(head)) fail('HEAD is not a full commit sha');
  if (expectedCommit !== undefined && expectedCommit !== head) fail(`requested commit does not match HEAD ${head}`);
  const exclusions = allowPublicManifest ? ['--', '.', ':!apps/web/public/releases/latest.json'] : [];
  const dirty = git('status', '--porcelain', ...exclusions);
  if (dirty && !allowDirty) fail(`git is dirty:\n${dirty}`);

  return { ok: true, version, commit: head, versionCode };
}

// Read in chunks so a multi-architecture release doesn't require a DMG-sized buffer.
function digest(file) {
  const stat = lstatSync(file);
  if (!stat.isFile()) fail(`expected a regular file: ${file}`);
  if (!stat.size) fail(`empty artifact: ${file}`);
  const sha = createHash('sha256');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const fd = openSync(file, 'r');
  try {
    let bytes;
    while ((bytes = readSync(fd, buffer, 0, buffer.length, null))) {
      sha.update(buffer.subarray(0, bytes));
    }
  } finally {
    closeSync(fd);
  }
  return { size: stat.size, sha256: sha.digest('hex') };
}

function describeArtifact(file, { version, versionCode, commit }) {
  const filename = basename(file);
  const prefix = `PlainList-${version}-`;
  if (!filename.startsWith(prefix)) fail(`artifact version mismatch: ${filename}`);
  const suffix = filename.slice(prefix.length);
  const macos = /^macos-(arm64|x64)\.(dmg|zip)$/.exec(suffix);
  if (!macos && suffix !== 'android.apk') fail(`unrecognized artifact name: ${filename}`);
  const target = macos
    ? { platform: 'macos', arch: macos[1] }
    : { platform: 'android', arch: 'universal', versionCode };
  return { version, commit, filename, ...target, ...digest(file) };
}

function recordArtifact(file, source, originalHash) {
  const receipt = describeArtifact(file, source);
  if (originalHash && receipt.sha256 !== originalHash) fail('staged APK differs from Gradle output');
  writeFileSync(file + '.build.json', JSON.stringify(receipt, null, 2) + '\n');
  return receipt;
}

export function recordAndroidBuild(source) {
  const output = 'apps/web/android/app/build/outputs/apk/release';
  const meta = readJson(`${output}/output-metadata.json`);
  const [apk] = meta.elements;
  if (meta.applicationId !== 'com.plainlist.app' || meta.variantName !== 'release' ||
      meta.elements.length !== 1 || apk.outputFile !== 'app-release.apk' ||
      apk.versionName !== source.version || apk.versionCode !== source.versionCode ||
      apk.filters?.length) {
    fail('Gradle APK metadata mismatch');
  }
  const built = digest(resolve(root, output, apk.outputFile));
  const file = resolve(root, `apps/web/.android-release/PlainList-${source.version}-android.apk`);
  return recordArtifact(file, source, built.sha256);
}

export function recordMacBuild(source, arch) {
  if (arch !== 'arm64' && arch !== 'x64') fail('expected macOS arm64 or x64');
  const dir = resolve(root, 'apps/web/.electron-stage/release');
  const app = resolve(dir, arch === 'arm64' ? 'mac-arm64' : 'mac', 'PlainList.app/Contents');
  const version = execFileSync('/usr/libexec/PlistBuddy', [
    '-c', 'Print :CFBundleShortVersionString', resolve(app, 'Info.plist'),
  ], { encoding: 'utf8' }).trim();
  const cpu = execFileSync('/usr/bin/lipo', ['-archs', resolve(app, 'MacOS/PlainList')], { encoding: 'utf8' }).trim();
  if (version !== source.version || cpu !== (arch === 'arm64' ? 'arm64' : 'x86_64')) {
    fail('macOS bundle metadata mismatch');
  }
  const base = resolve(dir, `PlainList-${source.version}-macos-${arch}`);
  const dmg = recordArtifact(base + '.dmg', source);
  return lstatSync(base + '.zip', { throwIfNoEntry: false }) ? [dmg, recordArtifact(base + '.zip', source)] : [dmg];
}

export function verifyArtifact(file, source) {
  const expected = describeArtifact(file, source);
  const receipt = file + '.build.json';
  let actual;
  try {
    if (!lstatSync(receipt).isFile()) fail('not a regular file');
    actual = JSON.parse(readFileSync(receipt, 'utf8'));
  } catch (error) {
    fail(`missing or invalid ${receipt}: ${error.message}`);
  }
  for (const [key, value] of Object.entries(expected)) {
    if (actual?.[key] !== value) fail(`receipt mismatch in ${key}: ${receipt}`);
  }
  return expected;
}
