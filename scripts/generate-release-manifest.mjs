#!/usr/bin/env node
import { readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { root, verifyArtifact, verifyReleaseTree } from './release-integrity.mjs';

function generate() {
  const args = process.argv.slice(2);
  const [expectedCommit, directory] = args.filter((arg) => arg !== '--write-public');
  if (!/^[0-9a-f]{40}$/.test(expectedCommit || '')) {
    throw new Error('usage: generate-release-manifest.mjs <40-char-commit> [artifact-dir] [--write-public]');
  }
  const source = verifyReleaseTree({ expectedCommit });
  const { commit, version } = source;
  const dir = resolve(directory || resolve(root, '.release-artifacts'));
  const names = readdirSync(dir).filter((name) => /\.(dmg|zip|apk)$/i.test(name)).sort();
  const artifacts = names.map((name) => {
    const { filename, platform, arch, sha256, size } = verifyArtifact(resolve(dir, name), source);
    return {
      platform, arch, filename,
      url: `https://github.com/rainhuang0220/PlainList/releases/download/v${version}/${name}`,
      mirrorUrl: `https://plainlist.space/downloads/${name}`,
      sha256, size,
    };
  });
  for (const arch of ['arm64', 'x64']) {
    if (!names.includes(`PlainList-${version}-macos-${arch}.dmg`)) throw new Error(`missing macOS ${arch} dmg`);
  }
  if (!names.includes(`PlainList-${version}-android.apk`)) throw new Error('missing Android apk');

  // A checkout or source edit while hashing must also stop publication.
  verifyReleaseTree({ expectedCommit });
  const json = JSON.stringify({
    version, commit, publishedAt: new Date().toISOString(),
    githubRelease: `https://github.com/rainhuang0220/PlainList/releases/tag/v${version}`,
    artifacts,
  }, null, 2) + '\n';
  const sums = artifacts.map((item) => `${item.sha256}  ${item.filename}\n`).join('');
  writeFileSync(resolve(dir, 'SHA256SUMS.txt'), sums);
  writeFileSync(resolve(dir, 'latest.json'), json);

  if (args.includes('--write-public')) {
    const outDir = resolve(root, 'apps/web/public/releases');
    mkdirSync(outDir, { recursive: true });
    writeFileSync(resolve(outDir, 'latest.json'), json);
  }
  process.stdout.write(json);
}

try {
  generate();
} catch (error) {
  console.error(`manifest: ${error.message}`);
  process.exitCode = 1;
}
