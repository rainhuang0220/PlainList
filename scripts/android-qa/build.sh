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
python3 - "$root/scripts/android-qa" <<'PY'
import sys
from pathlib import Path
qa = Path(sys.argv[1])
app = Path('app')
gradle = app / 'build.gradle'
gradle.write_text(gradle.read_text().replace('applicationId "com.plainlist.app"', 'applicationId "com.plainlist.app.qa"'))
assert 'applicationId "com.plainlist.app.qa"' in gradle.read_text()
strings = app / 'src/main/res/values/strings.xml'
strings.write_text(strings.read_text().replace('>PlainList<', '>PlainList QA<'))
(app / 'src/main/java/com/plainlist/app/MainActivity.java').write_bytes((qa / 'MainActivity.java').read_bytes())
page = app / 'src/main/assets/public/index.html'
page.write_text(page.read_text().replace('<head>', '<head><script>' + (qa / 'fixture.js').read_text() + '</script>'))
assert 'qaDiary' in page.read_text()
PY
./gradlew --offline --no-daemon --max-workers=2 assembleDebug
echo "QA_APK=$PWD/app/build/outputs/apk/debug/app-debug.apk"
