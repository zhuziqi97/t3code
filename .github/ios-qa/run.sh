#!/usr/bin/env bash
set -euo pipefail
suite=$1
language=$2
name=$suite-$language
bundle="$RUNNER_TEMP/C3Code.app"
if [[ $name == Smoke-Chinese && ${3:-} != control ]]; then
  ditto -x -k "$RUNNER_TEMP/C3Code.app.zip" "$RUNNER_TEMP/original"
  result=0
  bash "$0" Smoke Chinese control || result=$?
  test -s "$RUNNER_TEMP/evidence/Control-Chinese/summary.json"
  echo "Original simulator Smoke exit: $result"
elif [[ ${3:-} == control ]]; then
  name=Control-Chinese
  bundle="$RUNNER_TEMP/original/C3Code.app"
fi
out="$RUNNER_TEMP/evidence/$name"
mkdir -p "$out"
selection=$(xcrun simctl list devices available -j | python3 device.py "$language" 2>"$out/device.txt")
read -r model runtime <<< "$selection"
device=$(xcrun simctl create "QA-$name" "$model" "$runtime")
trap 'xcrun simctl shutdown "$device" || true; xcrun simctl delete "$device"' EXIT
xcrun simctl bootstatus "$device" -b
appearance=light
locale=zh-Hans
region=CN
if [[ $language == English ]]; then
  appearance=dark
  locale=en
  region=US
fi
if [[ $suite == Share ]]; then
  # The system share sheet opens C3 outside the XCTest host's launch arguments.
  xcrun simctl spawn "$device" defaults write NSGlobalDomain AppleLanguages -array "$locale"
  xcrun simctl spawn "$device" defaults write NSGlobalDomain AppleLocale "${locale%%-*}_$region"
  xcrun simctl shutdown "$device"
  xcrun simctl bootstatus "$device" -b
  xcrun simctl spawn "$device" defaults read NSGlobalDomain AppleLanguages >> "$out/device.txt"
  xcrun simctl spawn "$device" defaults read NSGlobalDomain AppleLocale >> "$out/device.txt"
fi
xcrun simctl ui "$device" appearance "$appearance"
echo "requested: $appearance" >> "$out/device.txt"
xcrun simctl install "$device" "$bundle"
results="$RUNNER_TEMP/$name.xcresult"
testcase="$suite/test$language"
cmd=(xcodebuild test -project C3Acceptance.xcodeproj -scheme Acceptance
     -destination "platform=iOS Simulator,id=$device" -parallel-testing-enabled NO
     -testLanguage "$locale" -testRegion "$region"
     -resultBundlePath "$results" -quiet)
if [[ $suite == Share ]]; then testcase="Smoke/testShare$language"; fi
if [[ $suite == Business ]]; then
  export QA_EVIDENCE="$RUNNER_TEMP/$name-private"
  mkdir -p "$QA_EVIDENCE"
  cmd=(bash fixtures/run.sh "$language" "$device" "${cmd[@]}")
fi
failed=0
"${cmd[@]}" -only-testing:"Smoke/$testcase" > "$RUNNER_TEMP/$name.log" 2>&1 || failed=1
if [[ $suite != Business && ( $failed == 1 || ( $suite == Smoke && $language == Chinese ) ) ]]; then
  # Keep only known startup failure markers, never raw simulator messages.
  if ! xcrun simctl spawn "$device" log show --last 5m --style compact --info \
      --predicate 'process == "C3Code" OR process == "expo-sharing-extension" OR (process == "securityd" AND eventMessage CONTAINS "C3Code")' \
      2>/dev/null | awk '
        /-34018|errSecMissingEntitlement/ { entitlement++ }
        /-25308|errSecInteractionNotAllowed/ { locked++ }
        /Mobile database operation failed|SQLITE_ERROR|SQLITE_CANTOPEN/ { database++ }
        /[Cc]ontainer.*[Gg]roup|[Gg]roup.*[Cc]ontainer/ { group++ }
        END { print "missingEntitlement", entitlement+0, "interactionNotAllowed", locked+0,
                    "databaseError", database+0, "groupMentions", group+0 }
      ' > "$out/startup.txt"; then
    echo "log unavailable" > "$out/startup.txt"
  fi
fi
if [[ $suite == Business ]]; then
  cp "$QA_EVIDENCE/business-$language.json" "$out/" || failed=1
else
  tail -50 "$RUNNER_TEMP/$name.log" | tee "$out/xcode.log"
fi
if [[ ! -d $results ]]; then
  echo "$name did not produce an XCTest result bundle" >&2
  exit 1
fi
if [[ $failed == 1 ]]; then
  # Business failures may quote pairing inputs. Retain source locations only.
  filter='[.. | objects | select(.nodeType == "Failure Message") | .name]'
  if [[ $suite == Business ]]; then
    filter='[.. | objects | select(.nodeType == "Failure Message") | .name | scan("Business[.]swift:[0-9]+")]'
  fi
  xcrun xcresulttool get test-results tests --path "$results" |
    jq "$filter" > "$out/failures.json" || failed=1
fi
xcrun xcresulttool export attachments --path "$results" --output-path "$RUNNER_TEMP/$name-images" || failed=1
python3 screenshots.py "$suite" "$RUNNER_TEMP/$name-images" "$out" || failed=1
xcrun xcresulttool get test-results summary --path "$results" |
  jq '{passedTests,failedTests,skippedTests,result}' > "$out/summary.json"
jq -e '.passedTests == 1 and .failedTests == 0' "$out/summary.json"
exit "$failed"
