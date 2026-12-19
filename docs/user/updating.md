# Updating C3 Code

The desktop app checks the Convene platform paired with this computer's primary
environment when the connection is configured, then periodically while it runs.
You can also check from **Settings → About**. The sidebar reminds you when that
platform offers a newer version. Checking does not interrupt your agents.

## Download and install

Choose **Go to download** to open the package for your operating system,
architecture and installation type. The link stays on the exact build that was
checked. Save your work and install it when you are ready; an update reminder
does not install software or restart the app. On Linux, DEB installations receive
a DEB link and AppImage installations receive an AppImage link. If no matching
package is published, open **Platform downloads** for the available packages.

An older client without update reminders needs one manual download from
**Convene → Help → Desktop client** before it can check for future releases.

## Upgrading from T3 Code for Convene 0.1.15-1

Quit T3 Code for Convene from its app menu or tray before opening C3 Code. If
you also run the old server as a background service, stop that service first.
C3 Code imports the default desktop profile and local data when you open it.
If C3 Code already has data, it keeps both copies. Use `T3CODE_HOME` to choose
the data directory explicitly. If you restore or change the old installation's
data after importing it, C3 Code asks before opening its existing copy. The two
copies stay separate.

If a damaged file prevents importing an attachment, a log, or a provider
profile, C3 Code keeps the originals in place and lists the affected paths in
`~/.c3-code/convene-home-imported`. Restore any missing provider data from
backup before resuming those sessions. If the main database cannot be copied,
the upgrade stops. Keep the old data and resolve the error before retrying.

On Linux, open C3 Code from the app menu after installing the DEB. If you use
AppImage, open the new AppImage and update your pinned shortcut to its location.
After a complete import and successful server startup, Linux keeps the old data in
`~/.convene-code-rollback/userdata`. Existing Git worktrees stay in their current
directories.

On Windows and macOS, keep the previous installation while trying the preview.
If the operating system asks you to authorize access to credentials, follow the
prompt and check your Convene connection before removing the previous app.

## Where updates come from

The source is the Convene platform paired with this desktop's primary environment.
Browsing a remote computer, project or WSL environment does not change it. Pairing
the primary environment with another platform clears the old result and checks
the new source. If it is not paired, connect it in **Settings → Convene** first.
Checks do not fall back to a preset platform or to upstream downloads.

The settings page shows the source, published version and last check. A failed
check is reported as a failure. The platform may offer an older version, or a
different build with the same display version; a different build is not ordered
as a newer version. Decide whether to download that revision yourself.

## Other machines and provider updates

The app and the server running your agents can be on different machines. A
version mismatch notice names the machine that needs an update. Updating this
desktop also replaces its bundled server. A separately installed server must be
updated on its own host using its installation method. To let a standalone
`c3-code update` download an archive, configure your organization's CLI archive
mirror with `T3CODE_RELEASE_BASE_URL` on that host.

The sidebar's **Update everything** can update providers and servers that support
that operation. Convene desktop packages require manual installation and are not
included in automatic download, restart or remote install steps. Check which
machines the confirmation lists before starting other updates: those operations
can interrupt their active agents and terminals.
**Settings → Maintenance → Continue threads after restarts** is on by default.
It resumes supported active threads after an update, crash, or machine
restart. Changes are saved to connected environments that support this setting;
update older servers first. If a supported environment was offline or has a
different value, use **Apply to all** in Settings after it connects.
T3 Code must start again on that machine;
the setting does not enable automatic startup. Terminal commands may still be
interrupted, and threads without saved provider resume state need a new message.
A thread that finished its turn to wait on a subagent, a background task, a Claude
monitor or `sleep` timer, or a command or other monitor the agent said it was waiting on is woken and told that this work
stopped. Other background shells and monitors, such as a dev server and its
watchdog, do not wake it; the thread learns about them with your next message.
A thread is not resumed while it waits for your approval, answer, or secret, or
while it is archived, snoozed, or settled. After three consecutive crash recoveries
of an unfinished turn, the thread waits for your next message, even when crashes
are more than five minutes apart. A completed turn or a planned shutdown resets
that limit.

Each server checks npm/Homebrew/pnpm using its own local registry and proxy settings.

## Update providers

Open **Settings → Providers** and click **Update now** on individual providers or **Update all** across connected environments. Running chats keep using their current CLI until they end; new sessions and model catalogs refresh automatically. (Provider update checks in **Settings → Maintenance** must be enabled to fetch model catalog updates.)

Turn on **Automatically update provider CLIs** in **Settings → Providers → Advanced** to install compatible updates per environment when no agent is working or waiting for your approval. A new release is installed once it has been out for a day, and a failed update is retried once a day later (requires provider update checks).

## Mobile updates

- Update connected environments and providers from **Settings → Environments** on mobile.
- Update the mobile app via the App Store or Google Play (background over-the-air updates apply on next app switch and preserve drafts/queued messages).

## Troubleshooting

- **Version mismatch**: Update whichever side (app or server) the connection notice names.
- **Failed update**: Retry once; confirm you updated the host machine (not just the client) and that only one server owns the T3 home directory.
- **macOS Alpha → Beta**: Open `/Applications/T3 Code (Beta).app` manually and re-pin it to the Dock.
- **Desktop won't start?** If the recovery window reports an incompatible migration history, use the build that last wrote to the database or install a compatible update. Select **Update** if available or **Copy details** for a bug report.

## C3 Code for Android

Scan the C3 Code download QR code or open the Convene download center on your
phone. Choose the official Android APK and open it after downloading. Android
may ask you to allow installation from the app that opened the file. Review the
system prompt and confirm the installation.

In C3 Code, sign in with Convene and approve access in your browser. Return to
the app, open **Your computers**, and select a computer already connected to
your Convene account. If you decline a permission, you can return and grant it
when you need the feature. To disconnect your Convene account from the phone,
choose **Sign out** in its account settings.

To check for later releases, open **Settings → About → Check for Android
updates**. Review the version, download size, and release notes. You can defer
the update, cancel the download, or retry a failed download. Once C3 Code
verifies the APK, tap **Install update** and confirm the replacement in Android.
If Android opens its installation permission settings, return to C3 Code and tap
**Install update** again after granting permission.
