# C3 Code for internal TestFlight and App Store review

Freeze one full commit for the app, sharing extension, signing scripts and workflows. On a Mac, start from a fresh detached checkout of that commit and compare `git rev-parse HEAD` with the reviewed SHA. In Actions, the protected workflow requires that same commit at the tip of main. If the merge changes the SHA, rebuild and review that revision before signing. The upstream EAS profiles target a different app.

The simulator acceptance workflow builds its own unsigned ZIP on the same commit. It verifies the ZIP before applying a temporary simulator signature to the extracted copy for Keychain testing. Preserve the original ZIP for the missing-entitlement control (`-34018`). A simulator result cannot establish production push or device signing readiness.

## After membership activation

1. The Account Holder accepts the [current agreements and creates an iOS app record](https://developer.apple.com/help/app-store-connect/create-an-app-record/add-a-new-app/). First register the explicit main ID `tech.ziqi.c3code.mobile` and extension ID `tech.ziqi.c3code.mobile.sharing`. Attach `group.tech.ziqi.c3code.mobile` to both and enable Push Notifications for the main ID. Create one app record for the main ID. Stop if the identifiers belong to another team.
2. Create an Apple Distribution identity with its private key and export a password-protected P12. Generate two App Store Connect distribution profiles for that identity after assigning capabilities. Do not use a Personal Team or a development profile. Confirm the build number in `apps/mobile/convene-version.json` is still unused for this version.
3. For API upload, arrange [App Store Connect API access](https://developer.apple.com/help/app-store-connect/get-started/app-store-connect-api/) and a team key with upload permission. An APNs key belongs on the notification sender. Do not copy it into the client or pass it as the upload key.
4. Use a trusted Mac with the supported Xcode SDK, CocoaPods and the repository's pinned Node and package manager. Start with a clean checkout without root .env or .env.local files or inherited test overrides. Use a dedicated macOS account with no parallel keychain operations.

## Build without signing

From the repository root, install dependencies and generate the native project in that fresh checkout. Keep `T3CODE_IOS_PERSONAL_TEAM`, `T3CODE_CONVENE_APNS_SANDBOX`, `C3_MOBILE_INTERNAL` and custom test endpoints unset.

```bash
export C3_MOBILE_REVISION="$(git rev-parse HEAD | cut -c1-10)"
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

## Export only with signing approval

For a local release, set `T3CODE_CONVENE_APPLE_TEAM_ID` to the paid team ID before generating the project. Use the same value for `C3_TEAM_ID`. Supply the following values privately for the indicated process only. Base64 is an encoding, not encryption. Keep the IPA in a private directory outside the checkout.

| Step   | Inputs                                                                                               |
| ------ | ---------------------------------------------------------------------------------------------------- |
| Both   | `C3_IPA_PATH` absolute path ending in .ipa, initially unused                                         |
| Sign   | `C3_TEAM_ID`, `C3_P12_BASE64`, `C3_P12_PASSWORD`, `C3_APP_PROFILE_BASE64`, `C3_SHARE_PROFILE_BASE64` |
| Upload | `C3_ASC_KEY_ID`, `C3_ASC_ISSUER_ID`, `C3_ASC_KEY_BASE64` (contents of the team API .p8)              |

Choose the distribution before signing. Both modes export locally with the version in `apps/mobile/convene-version.json`. Use separate IPA paths for each mode. For version 1.0.3 build 19, run only the approved command.

```bash
node scripts/c3-testflight/run.ts --distribution internal --confirm 'sign internal 1.0.3(19)'
node scripts/c3-testflight/run.ts --distribution release --confirm 'sign release 1.0.3(19)'
```

Internal sets `testFlightInternalTestingOnly` to true. Release sets it to false for possible App Store review. Neither command uploads. Both run the same profile, archive, export and IPA checks for both identifiers, versions, privacy manifests, signatures and App Group. Only the main app should carry production APNs. Stop at the failing stage and correct its inputs before rebuilding.

Restrict the `c3-testflight` environment to main, excluding tags. Use environment secrets for credentials and an environment variable for the team ID. Review the full SHA, distribution and action before approval. Actions defaults to internal and sign, verifies both targets and removes the temporary IPA. Local signing retains the verified IPA in the chosen private location.

## Separate upload approval

Only with explicit upload authorization, select upload and type the matching confirmation, for example `upload release 1.0.3(19)`. Actions signs, verifies and uploads in one protected job with separate step credentials. For local upload, remove signing inputs, supply the upload inputs and use the exact verified IPA, distribution and build with `--action upload` and the matching upload confirmation. The separate local command rechecks bundle metadata and signatures. It cannot establish the original export mode of an arbitrary IPA. If the response is lost, check delivery history before retrying.

Wait for [processing](https://developer.apple.com/help/app-store-connect/manage-builds/upload-builds/) and review export compliance. Verify sign-in, sharing, reconnect, production APNs and account isolation on a physical device. Upload approval does not authorize external testing, review submission or release.
