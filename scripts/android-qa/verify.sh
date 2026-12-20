#!/usr/bin/env bash
# Give the authorized test device serial and the QA APK path explicitly.
set -euo pipefail
: "${1:?device serial required}" "${2:?QA APK required}" "${ANDROID_HOME:?set Android SDK}"
adb=("$ANDROID_HOME/platform-tools/adb" -s "$1")
package=com.plainlist.app.qa
aapt=$(find "$ANDROID_HOME/build-tools" -name aapt -type f |sort |tail -1)
"$aapt" dump badging "$2" | grep "^package: name='$package' " >/dev/null
test "$("${adb[@]}" get-state)" = device
test "$("${adb[@]}" shell getprop ro.kernel.qemu |tr -d '\r')" != 1 || { echo 'Physical device required'; exit 1; }
"${adb[@]}" shell getprop ro.product.model
"${adb[@]}" shell getprop ro.build.version.release
"${adb[@]}" shell dumpsys webviewupdate | grep 'Current WebView' || true
"${adb[@]}" install -r "$2"
"${adb[@]}" shell am start -W -n "$package/com.plainlist.app.MainActivity"
pid=$("${adb[@]}" shell pidof "$package" |tr -d '\r')
[[ $pid =~ ^[1-9][0-9]+$ ]] && test "$pid" -gt 1 || exit 1
for i in {1..55}; do
  result=$("${adb[@]}" logcat -d --pid="$pid" -s PlainListQA |tail -1)
  if [[ $result == *'PASS native composition, conflict and draft'* ]]; then echo "$result"; exit 0; fi
  if [[ $result == *'FAIL '* ]]; then echo "$result"; exit 1; fi
  sleep 1
done
echo 'No verified result' >&2
exit 1
