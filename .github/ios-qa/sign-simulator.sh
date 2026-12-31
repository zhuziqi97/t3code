#!/usr/bin/env bash
# The original simulator archive stays intact for the unsigned control.
set -euo pipefail
app=$1
test "$app" = "$RUNNER_TEMP/C3Code.app"
group=group.tech.ziqi.c3code.mobile
sign() {
  local target=$1 id=$2 plist="$RUNNER_TEMP/$2.plist"
  test "$(plutil -extract DTPlatformName raw "$target/Info.plist")" = iphonesimulator
  test "$(plutil -extract CFBundleIdentifier raw "$target/Info.plist")" = "$id"
  cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>application-identifier</key><string>C3SIMULATR.$id</string>
<key>keychain-access-groups</key><array><string>C3SIMULATR.$id</string></array>
<key>com.apple.security.application-groups</key><array><string>$group</string></array>
</dict></plist>
PLIST
  codesign --force --sign - --timestamp=none --entitlements "$plist" "$target"
  codesign --verify --strict "$target"
  codesign -d --entitlements - --xml "$target" > "$plist.actual"
  test "$(plutil -extract keychain-access-groups.0 raw "$plist.actual")" = "C3SIMULATR.$id"
  test "$(plutil -extract com.apple.security.application-groups.0 raw "$plist.actual")" = "$group"
}
sign "$app"/PlugIns/*.appex tech.ziqi.c3code.mobile.sharing
sign "$app" tech.ziqi.c3code.mobile
