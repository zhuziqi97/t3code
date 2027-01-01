# T3 Code Mobile

> [!NOTE]
> To install the released app from the App Store or Google Play, see [Mobile app](../../docs/user/install.md#mobile-app). This guide covers building it from source.

## Quickstart

> [!NOTE]
> Uses native modules so using Expo Go is not supported. You need to use the Expo Dev Client.

This app has four variants:

- `development`: Expo dev client, installable side-by-side as `T3 Code Dev`
- `preview`: persistent internal preview build, installable side-by-side as `T3 Code Preview`
- `production`: store/release build as `T3 Code`
- `convene`: independent Convene build as `C3 Code`

Run commands from `apps/mobile`.

T3 Connect is optional and disabled in a fresh clone. Public configuration belongs in the
repository-root `.env` or `.env.local`, not an `apps/mobile/.env` file. See
[`../../.env.example`](../../.env.example).

## Convene sign-in

Choose **Sign in with Convene** in the Convene build. The system browser asks you to approve
the phone and returns to C3 Code. The app lists your computers and connects to online ones.
Change the Convene address on the app's start screen if you use a different server. The public
default is `https://frps.ziqi.ac.cn:11001`. Development builds can also use an HTTP loopback
address for an isolated platform.

An explicitly paired local-network route to the same environment is preferred, with Convene as a
fallback. Signing out revokes the phone's Convene authorization and keeps its direct routes.
Use **Open in C3 Code** from a Convene-hosted session menu to continue that session on the phone.
Older single-use links require signing in from the updated app.

## Convene notifications

The Convene build uses `tech.ziqi.c3code.mobile` on both platforms. Signing in and allowing
notifications binds this phone to Convene. Tapping an approval request or end-of-turn notice opens
the runner's session. On devices authorized for platform data, issue notifications open
the issue or the referenced comment. You can turn mentions, new comments, status changes
and assignments on or off separately. A comment mentioning you uses the mention setting only.
Signing out revokes the binding along with the device grant.

In an internal build, use **Settings → Push testing** to register again, copy an APNs token or TIMPush registration ID
for a direct test, or unregister this phone. Android test taps without a business payload still
open this screen. Select **Read last notification tap** to check the test identifier.

On Android, configure that package and the APK's signing certificate in AppGallery Connect and
the Huawei channel in TIMPush. Keep the downloaded files and Push client key in local build
configuration. Set `T3CODE_TIMPUSH_CONFIG_FILE` to `timpush-configs.json`,
`T3CODE_TIMPUSH_HUAWEI_SERVICES_FILE` to `agconnect-services.json`, plus
`T3CODE_TIMPUSH_SDK_APP_ID` and `T3CODE_TIMPUSH_APP_KEY`. File paths can be absolute or relative
to `apps/mobile`. Keep `APP_VARIANT` exported through Gradle assembly because Expo embeds the
runtime application configuration during that step. Sign the APK with the certificate used in
the console.

For Google FCM, download `timpush-configs.json` with both the Huawei and FCM certificates
selected. Set `T3CODE_TIMPUSH_FCM_GOOGLE_SERVICES_FILE` to the Firebase Android app's
`google-services.json`. Upload the service account private key only to the TIMPush console.

```bash
export APP_VARIANT=convene
pnpm exec expo prebuild --clean --platform android --no-install
(cd android && ./gradlew :app:assembleRelease -PreactNativeArchitectures=arm64-v8a)
```

Official Convene Android releases ship a single `arm64-v8a` APK using the standard filename
`C3-Code-Android-<version>-<build>.apk` (prebuild defaults `reactNativeArchitectures=arm64-v8a`
for `APP_VARIANT=convene`). Run `vp run convene:android-apk verify --apk <path>` to confirm the
packaged native libraries contain only `arm64-v8a`, and check that `assets/app.config` reports
`extra.appVariant` as `convene` before distributing the build.

From the TIMPush console, use Push → Integration Testing to send a notification to the registered
installation. To send a test with a receipt from the command line, run
`node scripts/test-convene-timpush.ts <registration-id>` from the repository root with
`T3CODE_TIMPUSH_SDK_APP_ID` and `T3CODE_TIMPUSH_ADMIN_USER_SIG_FILE` set. The file contains a short-lived
App administrator UserSig. The returned test ID should match the payload read on the phone.

On iOS, set `T3CODE_CONVENE_APPLE_TEAM_ID` to the team that owns the Bundle ID with Push
Notifications enabled. Provision the share extension `tech.ziqi.c3code.mobile.sharing` and
enable the App Group `group.tech.ziqi.c3code.mobile` for both targets. Use
`T3CODE_CONVENE_APNS_SANDBOX=1` for a development push entitlement.
Use the matching APNs endpoint for the signed build. Keep the APNs signing key on the sender.

```bash
APP_VARIANT=convene pnpm exec expo prebuild --clean --platform ios --no-install
```

## Development

For simulator, emulator, or Android phone development, boot or connect a device, then install the
native client that matches this checkout before starting Metro:

```bash
vp run mobile:install ios [simulator-udid]
# Or: vp run mobile:install android [emulator-or-phone-serial]
vp run dev:client
```

The device argument can be omitted when exactly one device is booted or connected. The helper
compares this checkout's Expo fingerprint and the installed binary with its last install record,
and reuses a matching client. Otherwise it installs the build for that fingerprint from
`~/.cache/t3code/native-clients/artifacts`, then the shared task cache, and builds only when
neither has it. A build runs in the `Mobile Dev Client` workflow (Blacksmith runners with warm
Gradle and ccache state, and a macOS runner for iOS) when `gh` may dispatch workflows on
`pingdotgg/t3code` and HEAD is pushed; the helper waits for the client in the shared cache.
Otherwise, or when HEAD lacks your native edits or `T3_NATIVE_CLIENT_BUILD=local` is set, it builds
on this machine. Main's client is built there on every native change, so most checkouts hit. One
iOS simulator build serves every iPhone and iPad simulator, and one APK per ABI (x86_64 or
arm64-v8a) serves every emulator and phone of that ABI. Build output goes to the log file it prints
(`T3_NATIVE_CLIENT_VERBOSE=1` streams it instead). Builds are shared back when your task-cache login
(`bash infra/task-cache/install.sh`) can write. `T3_NATIVE_CLIENT_CACHE=read` skips the upload and
`off` skips the shared cache. Physical iPhones still use `vp run ios:dev`.

A machine that must never build native clients (one short on memory, or shared with other work)
can make this helper remote-only: create an empty `~/.config/t3-task-cache/remote-only` file, or set
`T3_NATIVE_CLIENT_BUILD=remote`. The file wins over `T3_NATIVE_CLIENT_BUILD=local`, and a file the
helper cannot check counts as present. It still uses installed clients, local and shared cache hits,
and Blacksmith builds (which need the task-cache login and a `gh` that may dispatch the workflow).
When those miss, it fails with the next steps instead of building here or on EAS. Running
`vp run android:dev`, `expo run`, or `./gradlew` directly is not affected.

`--session <name>` installs into an agent-device session opened elsewhere, such as a device pool
or a cloud simulator, instead of a local device: `vp run mobile:install android --session pool-1
--metro http://<this-machine>:8081`. Android defaults to x86_64. Use `--abi arm64-v8a` for ARM.
With a `ci-reader` login, the session host can download the client directly from the shared cache.
If that login is missing or the download fails, the helper resolves the client as for a local
install and sends it to the device. The writer token stays on the caller's machine.
Use `--prepare` to resolve the client before starting a device lease.

For a read-only decision, run `node ../../scripts/mobile-native-client.ts check <ios|android>
[device]`: exit 0 means compatible, 2 means an install is needed, and 1 means an operational error.
An externally installed client is unverified until the helper installs it once.

Start Metro for an already verified dev client:

```bash
vp run dev:client
```

Metro keeps its transform cache between ordinary starts. If the cache itself is causing stale or
invalid output, clear it for one development-client start:

```bash
vp run dev:client:reset
```

Run that reset once after installing or changing the Uniwind dependency patch. Cached transforms
can otherwise reference its previous pnpm package path. Ordinary Metro starts still keep the cache.

Component edits use Fast Refresh. See [mobile development lifecycle](../../docs/internals/13_mobile-development.md)
before changing runtime ownership or refresh behavior.

Build and run the local iOS dev client:

```bash
vp run ios:dev
```

After changing a native dependency patch, rerun CocoaPods before rebuilding an existing iOS
project. pnpm gives each patch hash a new package path; Pods can otherwise keep compiling the
previous directory.

If your Xcode account only has a Personal Team, use a bundle identifier you control and opt into the
reduced-capability local build. Personal Team builds omit the widget and share extensions, push
entitlement, and native Sign in with Apple entitlement; builds without this opt-in are unchanged.

```bash
T3CODE_IOS_PERSONAL_TEAM=1 \
T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID=com.example.t3code.dev \
vp run ios:dev
```

Build and install a self-contained Release app that does not need Metro:

```bash
vp run ios:release
```

The Personal Team equivalent also needs a unique bundle identifier:

```bash
T3CODE_IOS_PERSONAL_TEAM=1 \
T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID=com.example.t3code \
vp run ios:release
```

Build and run the local iOS preview app:

```bash
vp run ios:preview
```

Inspect the resolved Expo config for a variant:

```bash
vp run config:dev
vp run config:preview
```

Run static checks for mobile native code:

```bash
node ../../scripts/mobile-native-static-check.ts
```

The native lint task runs SwiftLint for Swift plus ktlint and detekt for Kotlin. Missing native tools are reported as warnings and skipped locally. CI installs the default toolset from `apps/mobile/Brewfile` before running the native checks.

## EAS Builds

Preview and production variants use Expo fingerprinting so OTA updates only reach binaries with matching native dependencies, config plugins, and patches. CI uses the `preview:dev` profile to reuse a compatible native build when possible.

The development variant uses `appVersion` to avoid recalculating the native fingerprint for each Metro launch manifest. `MOBILE_VERSION_POLICY` can override either default. If you distribute a custom Release build with the development identity and publish OTA updates to it, set `MOBILE_VERSION_POLICY=fingerprint` for both its build and updates. Changing the runtime policy requires a native rebuild for OTA matching; an existing dev client can still load local Metro bundles.

For preview or production EAS environments, set `T3CODE_CLERK_PUBLISHABLE_KEY`,
`T3CODE_CLERK_JWT_TEMPLATE`, and `T3CODE_RELAY_URL`
as EAS environment variables. Expo config maps the canonical values into the mobile build.

Create a PR preview dev-client build manually:

```bash
vp run eas:ios:preview:dev
```

Create a cloud dev-client build:

```bash
vp run eas:ios:dev
```

Create a persistent preview build:

```bash
vp run eas:ios:preview
```

Android equivalents:

```bash
vp run eas:android:dev
vp run eas:android:preview:dev
vp run eas:android:preview
```
