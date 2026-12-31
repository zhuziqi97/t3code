# C3 Code for TestFlight

For Build 18, use source commit `39197d5cb953d08d34078ae05c114e007d37236d` and copy the reviewed main branch’s `scripts/c3-ios` and `scripts/c3-testflight` directories over it as the workflow does. Use the Convene variant of `apps/mobile`. The upstream EAS production and TestFlight profiles target another product. The simulator ZIP cannot be signed for distribution. Start with the reviewed source revision for the device archive.

## After membership activation

1. The Account Holder accepts the [current agreements and creates an iOS app record](https://developer.apple.com/help/app-store-connect/create-an-app-record/add-a-new-app/). First register the explicit main ID `tech.ziqi.c3code.mobile` and extension ID `tech.ziqi.c3code.mobile.sharing`. Attach `group.tech.ziqi.c3code.mobile` to both and enable Push Notifications for the main ID. Create one app record for the main ID. Stop if the identifiers belong to another team.
2. Create an Apple Distribution identity with its private key and export a password-protected P12. Generate two App Store Connect distribution profiles for that identity after assigning capabilities. Do not use a Personal Team or a development profile. Confirm the build number in `apps/mobile/convene-version.json` is still unused for this version.
3. For API upload, arrange [App Store Connect API access](https://developer.apple.com/help/app-store-connect/get-started/app-store-connect-api/) and a team key with upload permission. An APNs key belongs on the notification sender. Do not copy it into the client or pass it as the upload key.
4. Use a trusted Mac with the supported Xcode SDK, CocoaPods and the repository's pinned Node and package manager. Start with a clean checkout without root .env or .env.local files or inherited test overrides. Use a dedicated macOS account with no parallel keychain operations.

## Build without signing

From the repository root, install dependencies and generate the native project in that fresh checkout. Keep `T3CODE_IOS_PERSONAL_TEAM`, `T3CODE_CONVENE_APNS_SANDBOX`, `C3_MOBILE_INTERNAL` and custom test endpoints unset.

```bash
export APP_VARIANT=convene EXPO_NO_DOTENV=1 EXPO_NO_TELEMETRY=1
vp install --frozen-lockfile --filter=@t3tools/mobile... --filter=@t3tools/scripts... --filter=@t3tools/monorepo
(
  cd apps/mobile
  node node_modules/expo/bin/cli prebuild --platform ios --no-install --template ./node_modules/expo/template.tgz
  pod install --project-directory=ios
)
export C3_ARCHIVE_PATH="$(mktemp -d)/C3Code.xcarchive"
node scripts/c3-ios/archive-unsigned.ts
```

## Sign and upload only with release approval

For a local release, set `T3CODE_CONVENE_APPLE_TEAM_ID` to the paid team ID before generating the project. Use the same value for `C3_TEAM_ID`. Supply the following values privately for the indicated process only. Base64 is an encoding, not encryption. Keep the IPA in a private directory outside the checkout.

| Step   | Inputs                                                                                               |
| ------ | ---------------------------------------------------------------------------------------------------- |
| Both   | `C3_IPA_PATH` absolute path ending in .ipa, initially unused                                         |
| Sign   | `C3_TEAM_ID`, `C3_P12_BASE64`, `C3_P12_PASSWORD`, `C3_APP_PROFILE_BASE64`, `C3_SHARE_PROFILE_BASE64` |
| Upload | `C3_ASC_KEY_ID`, `C3_ASC_ISSUER_ID`, `C3_ASC_KEY_BASE64` (contents of the team API .p8)              |

Run `node scripts/c3-testflight/run.ts --action sign --confirm '1.0.2(18)'` first. Only after both bundled targets pass verification, remove signing inputs and use the upload inputs with the same IPA path. Run `node scripts/c3-testflight/run.ts --action upload --confirm '1.0.2(18)'` once. On a lost response check the build and delivery history in App Store Connect before retrying.

Restrict the c3-testflight environment to the main branch only, excluding tags. The designated reviewer may also trigger the run. Check the exact commit and action before approving deployment. Use its environment variable for the team ID and environment secrets for all credential inputs. Never store these as repository-wide secrets. Select sign for a temporary validation run or upload to sign, verify and deliver in one job. No signed IPA is retained by Actions.

## After upload

Wait for [processing](https://developer.apple.com/help/app-store-connect/manage-builds/upload-builds/), review export compliance and confirm the build in TestFlight. This export is for internal testers only. On a physical device verify sign-in, sharing from another app, reconnect, production APNs delivery and account isolation.
