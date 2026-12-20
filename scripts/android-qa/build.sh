#!/usr/bin/env bash
# Run from a clean checkout after npm ci && npm run build:web.
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"
target=$(mktemp -d "${TMPDIR:-/tmp}/plainlist-device.XXXXXXXX")
echo "QA_ROOT=$target"
test -s apps/web/dist/index.html
git archive HEAD apps/web/android apps/web/package.json apps/web/capacitor.config.ts | tar -xf - -C "$target"
ln -s "$root/node_modules" "$target/node_modules"
cp -R apps/web/dist "$target/apps/web/"
cd "$target/apps/web"
"$root/node_modules/.bin/cap" sync android
cd android
python3 - "$root/scripts/android-qa" "$root/node_modules/@capacitor/android/capacitor/src/main/res/layout" <<'PY'
import sys
from pathlib import Path
qa = Path(sys.argv[1])
app = Path('app')
gradle = app / 'build.gradle'
gradle.write_text(gradle.read_text().replace('applicationId "com.plainlist.app"', 'applicationId "com.plainlist.app.qa"'))
assert 'applicationId "com.plainlist.app.qa"' in gradle.read_text()
strings = app / 'src/main/res/values/strings.xml'
strings.write_text(strings.read_text().replace('>PlainList<', '>PlainList QA<'))
for name in ('MainActivity.java', 'QaWebView.java'):
    (app / 'src/main/java/com/plainlist/app' / name).write_bytes((qa / name).read_bytes())
xml = Path(sys.argv[2]) / 'capacitor_bridge_layout_main.xml'
layout = app / 'src/main/res/layout' / xml.name
layout.parent.mkdir(parents=True, exist_ok=True)
layout.write_text(xml.read_text().replace('com.getcapacitor.CapacitorWebView', 'com.plainlist.app.QaWebView'))
assert 'com.plainlist.app.QaWebView' in layout.read_text()
page = app / 'src/main/assets/public/index.html'
page.write_text(page.read_text().replace('<head>', '<head><script>' + (qa / 'fixture.js').read_text() + '</script>'))
assert page.read_text().count('window.qaDiary =') == 1
PY
./gradlew --offline --no-daemon --max-workers=2 assembleDebug
echo "QA_APK=$PWD/app/build/outputs/apk/debug/app-debug.apk"
