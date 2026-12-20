# 发布产物一致性

正式构建和生成清单须使用同一个干净的 Git 提交。运行 `npm run release:verify` 检查根目录、Web、API、Android 的版本与打包配置。开发期间可用 `RELEASE_ALLOW_DIRTY=1 node scripts/release.mjs verify` 在有改动的工作树内预检。日常 Web、Android debug 和桌面开发构建照旧。

## 构建与汇总

1. 正式发布时，在准备好各端构建环境的机器上分别运行 `npm run desktop:dist:mac` 和 `npm run mobile:android:release`。两台机器须签出同一提交。构建脚本会在开始和结束时校验提交和版本。Android 还会对照 Gradle 的 release 包名、版本号、版本编码和 APK 内容，macOS 会读取应用内版本和可执行文件架构。
2. 将 `apps/web/.electron-stage/release` 下的 arm64、x64 两份 DMG 和 `apps/web/.android-release` 下的通用 APK，连同各自的 `.build.json` 文件复制到空的 `.release-artifacts/`。可选的 macOS ZIP 也须附带同名记录。构建记录只用于发布校验，网站无需提供这些文件。
3. 运行 `node scripts/release.mjs manifest "$(git rev-parse HEAD)" .release-artifacts`。验证通过会生成 `latest.json` 和 `SHA256SUMS.txt`。如需同时更新仓库中的公开清单，追加 `--write-public`，放到全部构建完成后执行。脚本不会自行联网或发布。
4. 如需源代码包，用 `bash scripts/package-release-source.sh .release-artifacts/source.tar.gz`。在更新公开清单前执行。源代码包从该提交的 Git 树生成，本地数据和忽略的签名文件不会随工作目录一起打包。

若缺少记录，或发现混合版本、提交不符、文件为空、校验和不符，请在目标提交重新构建对应平台。不要给已有文件手填构建记录。直接运行清单生成器同样会核验。两条镜像上传脚本在执行远程操作前也会校验待上传文件。

构建记录用于发现错包、旧包和复制损坏。它依赖受信任的构建机器与传输渠道，无法验证同时被替换的产物和构建记录。保留 Android 与 macOS 原有签名校验。离线合成产物回归使用 `node --test scripts/generate-release-manifest.test.mjs`。
