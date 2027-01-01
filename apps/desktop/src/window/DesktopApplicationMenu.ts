import {
  createI18n,
  formatDesktopUpdateMessage,
  resolveLanguage,
  type SupportedLanguage,
} from "@t3tools/client-runtime/i18n";
import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@t3tools/contracts/settings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { DesktopUpdateChannel } from "@t3tools/contracts/ipc";
import * as Electron from "electron";
import { msg } from "gt-i18n";

import { makeComponentLogger } from "../app/DesktopObservability.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronMenu from "../electron/ElectronMenu.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { applyLanguage, m } from "../i18n/messages.ts";
import * as DesktopCustomFrontend from "../app/DesktopCustomFrontend.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopUpdates from "../updates/DesktopUpdates.ts";
import { pickCustomFrontend } from "./DesktopFrontendPicker.ts";
import * as DesktopWindow from "./DesktopWindow.ts";

export class DesktopApplicationMenuActionError extends Schema.TaggedError<DesktopApplicationMenuActionError>()(
  "DesktopApplicationMenuActionError",
  {
    action: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Desktop menu action "${this.action}" failed.`;
  }
}

export class DesktopApplicationMenu extends Context.Service<
  DesktopApplicationMenu,
  {
    readonly configure: Effect.Effect<void, DesktopClientSettings.DesktopClientSettingsReadError>;
    readonly syncLanguage: (settings: ClientSettings) => Effect.Effect<void>;
    /** For dialogs shown before the menu exists. */
    readonly applySavedLanguage: Effect.Effect<void>;
  }
>()("@t3tools/desktop/window/DesktopApplicationMenu") {}

type DesktopApplicationMenuRuntimeServices =
  | DesktopUpdates.DesktopUpdates
  | DesktopWindow.DesktopWindow
  | ElectronShell.ElectronShell
  | ElectronWindow.ElectronWindow
  | DesktopEnvironment.DesktopEnvironment
  | ElectronDialog.ElectronDialog;

const { logInfo: logUpdaterInfo } = makeComponentLogger("desktop-updater");

const { logError: logMenuError } = makeComponentLogger("desktop-menu");

const dispatchMenuAction = Effect.fn("desktop.menu.dispatchMenuAction")(function* (
  action: string,
): Effect.fn.Return<void, DesktopWindow.DesktopWindowError, DesktopWindow.DesktopWindow> {
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  yield* desktopWindow.dispatchMenuAction(action, {
    reveal: action !== "paste-as-text",
  });
});

const zoomMainWindow = Effect.fn("desktop.menu.zoomMainWindow")(function* (
  direction: DesktopWindow.MainWindowZoomDirection,
): Effect.fn.Return<void, never, DesktopWindow.DesktopWindow> {
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  yield* desktopWindow.zoomMain(direction);
});

const runMainContentsCommand = Effect.fn("desktop.menu.runMainContentsCommand")(function* (
  command: DesktopWindow.MainWindowContentsCommand,
): Effect.fn.Return<void, never, DesktopWindow.DesktopWindow> {
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  yield* desktopWindow.runMainContentsCommand(command);
});

const trackLabel = (channel: DesktopUpdateChannel) =>
  channel === "nightly"
    ? m(msg({ context: "release track" })`Nightly`)
    : m(msg({ context: "release track" })`Stable`);

type MenuTranslate = ReturnType<typeof createI18n>["t"];

const checkForUpdatesFromMenu = Effect.fn("desktop.menu.checkForUpdates")(function* (
  getTranslate: () => MenuTranslate,
) {
  const updates = yield* DesktopUpdates.DesktopUpdates;
  const electronDialog = yield* ElectronDialog.ElectronDialog;
  const result = yield* updates.check("menu");
  let updateState = result.state;
  const t = getTranslate();

  if (updateState.convene && updateState.status !== "downloaded") {
    const canDownload =
      updateState.status === "available" &&
      Boolean(updateState.convene.downloadUrl ?? updateState.convene.downloadsUrl);
    const response = yield* electronDialog.showMessageBox({
      type: updateState.status === "error" ? "warning" : "info",
      title: t("menu.checkForUpdates"),
      message: updateState.message
        ? formatDesktopUpdateMessage(updateState.message, t)
        : t("update.platform.current"),
      ...(updateState.convene.baseUrl
        ? { detail: `${t("update.platform.source")}: ${updateState.convene.baseUrl}` }
        : {}),
      buttons: canDownload ? [t("update.platform.download"), t("common.cancel")] : [t("common.ok")],
    });
    if (!canDownload || response.response !== 0) return;
    const download = yield* updates.download;
    if (download.state.status !== "downloaded") return;
    updateState = download.state;
  }

  while (updateState.status === "downloaded") {
    const version = updateState.downloadedVersion ?? updateState.availableVersion;
    const isConveneAppImagePilot = updateState.convene?.appImageDeltaPilot === true;
    const { response } = yield* electronDialog.showMessageBox(
      isConveneAppImagePilot
        ? {
            type: "info",
            title: m(msg("Update ready")),
            message:
              version === null
                ? m(msg("A new version of C3 Code is ready to apply."))
                : m(msg`C3 Code ${{ version }} is ready to apply.`),
            detail: m(
              msg(
                "This replaces the AppImage file on disk. C3 Code will not restart automatically; quit and reopen it when you're ready.",
              ),
            ),
            buttons: [m(msg("Install")), m(msg("Later"))],
            defaultId: 0,
            cancelId: 1,
          }
        : {
            type: "info",
            title: m(msg("Update ready")),
            message:
              version === null
                ? m(msg("A new version of C3 Code is ready to install."))
                : m(msg`C3 Code ${{ version }} is ready to install.`),
            detail: m(
              msg("C3 Code will restart to install it. Any running tasks will be interrupted."),
            ),
            buttons: [m(msg({ context: "button, restarts the app" })`Restart`), m(msg("Later"))],
            defaultId: 0,
            cancelId: 1,
          },
    );
    if (response !== 0) return;
    if (version === null) return yield* updates.install.pipe(Effect.asVoid);
    const result = yield* updates.installConfirmed(version);
    if (isConveneAppImagePilot && result.accepted) {
      yield* electronDialog.showMessageBox({
        type: result.completed ? "info" : "warning",
        title: result.completed ? m(msg("Update installed")) : t("menu.checkForUpdates"),
        message:
          result.state.message ??
          (result.completed
            ? m(
                msg`Update ${{ version }} has been applied to the AppImage. Quit and reopen C3 Code to finish updating.`,
              )
            : m(msg("Could not apply the AppImage update."))),
        buttons: [t("common.ok")],
      });
      return;
    }
    if (result.accepted || result.state.downloadedVersion === version) return;
    updateState = result.state;
  }

  if (updateState.status === "up-to-date") {
    yield* electronDialog.showMessageBox({
      type: "info",
      title: t("update.menu.upToDate.title"),
      message: t("update.menu.upToDate.message", { version: updateState.currentVersion }),
      buttons: [t("common.ok")],
    });
  } else if (updateState.status === "manual" && updateState.availableVersion) {
    yield* electronDialog.showMessageBox({
      type: "info",
      title: m(msg("Manual update required")),
      message: m(msg`C3 Code ${{ version: updateState.availableVersion }} is available.`),
      detail: m(
        msg(
          "This copy can’t install updates. Run the AppImage directly or install the .deb on Ubuntu or Debian.",
        ),
      ),
      buttons: [t("common.ok")],
    });
  } else if (updateState.status === "available") {
    const { response } = yield* electronDialog.showMessageBox({
      type: "info",
      title: m(msg("Update available")),
      message:
        updateState.availableVersion === null
          ? m(msg("A new version of C3 Code is available."))
          : m(msg`C3 Code ${{ version: updateState.availableVersion }} is available.`),
      detail: m(msg`You're running C3 Code ${{ version: updateState.currentVersion }}.`),
      buttons: [m(msg({ context: "button, downloads an app update" })`Download`), m(msg("Later"))],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) yield* updates.download;
  } else if (updateState.status === "downloading") {
    yield* electronDialog.showMessageBox({
      type: "info",
      title: m(msg("Update downloading")),
      message:
        updateState.availableVersion === null
          ? m(msg("A new version of C3 Code is already downloading."))
          : m(msg`C3 Code ${{ version: updateState.availableVersion }} is already downloading.`),
      buttons: [m(msg("OK"))],
    });
  } else if (updateState.status === "error") {
    yield* electronDialog.showMessageBox({
      type: "warning",
      title: t("update.menu.checkFailed.title"),
      message: t("update.menu.checkFailed.message"),
      detail:
        updateState.trackMismatch !== undefined
          ? m(
              msg`This ${{ build: trackLabel(updateState.trackMismatch.buildChannel) }} build can't update from the ${{ saved: trackLabel(updateState.channel) }} track on its own. Switch the update track back to ${{ build: trackLabel(updateState.trackMismatch.buildChannel) }}, or use Review beside Update track to retry the switch to ${{ saved: trackLabel(updateState.channel) }}.`,
            )
          : updateState.message === null
            ? t("update.menu.unknownError")
            : formatDesktopUpdateMessage(updateState.message, t),
      buttons: [t("common.ok")],
    });
  }
});

const handleCheckForUpdatesMenuClick = Effect.fn("desktop.menu.handleCheckForUpdatesClick")(
  function* (getTranslate: () => MenuTranslate) {
    const updates = yield* DesktopUpdates.DesktopUpdates;
    const electronDialog = yield* ElectronDialog.ElectronDialog;
    const disabledReason = yield* updates.disabledReason;
    if (Option.isSome(disabledReason)) {
      const t = getTranslate();
      yield* logUpdaterInfo("manual update check requested, but updates are disabled", {
        disabledReason: disabledReason.value,
      });
      yield* electronDialog.showMessageBox({
        type: "info",
        title: t("update.menu.unavailable.title"),
        message: t("update.menu.unavailable.message"),
        detail: formatDesktopUpdateMessage(disabledReason.value, t),
        buttons: [t("common.ok")],
      });
      return;
    }

    // The result dialogs need no main window. Opening one before the backend
    // answers strands the renderer on a failed auth bootstrap.
    const desktopWindow = yield* DesktopWindow.DesktopWindow;
    yield* desktopWindow.activate;
    yield* checkForUpdatesFromMenu(getTranslate);
  },
);

/** @public */
export const make = Effect.gen(function* () {
  const electronMenu = yield* ElectronMenu.ElectronMenu;
  const frontend = yield* DesktopCustomFrontend.DesktopCustomFrontend;
  const settings = yield* DesktopAppSettings.DesktopAppSettings;
  const electronApp = yield* ElectronApp.ElectronApp;
  const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const context = yield* Effect.context<DesktopApplicationMenuRuntimeServices>();
  const runPromise = Effect.runPromiseWith(context);
  const i18n = createI18n();
  let menuLanguage: SupportedLanguage | undefined;
  let currentTranslate = i18n.getFixedT("en");
  const runSync = Effect.runSyncWith(context);

  const runMenuEffect = <E>(
    action: string,
    effect: Effect.Effect<void, E, DesktopApplicationMenuRuntimeServices>,
  ) => {
    void runPromise(
      effect.pipe(
        Effect.annotateLogs({ action }),
        Effect.withSpan("desktop.menu.action"),
        Effect.catchCause((cause) => {
          const error = new DesktopApplicationMenuActionError({ action, cause });
          return logMenuError(error.message, { error });
        }),
      ),
    );
  };

  const syncLanguage = Effect.fn("desktop.menu.syncLanguage")(function* (
    preferences: ClientSettings,
    refresh = false,
  ) {
    const systemLocale = yield* electronApp.systemLocale;
    const language = resolveLanguage(preferences.languagePreference, [systemLocale]);
    if (language === menuLanguage && !refresh) return;
    yield* applyLanguage(language);
    const t = i18n.getFixedT(language);
    const saved = (yield* settings.get).customFrontend;
    const active = frontend.current() !== undefined;
    const source = saved && ("server" in saved ? saved.server : saved.directory);
    const chooseFrontend = pickCustomFrontend(
      settings.get.pipe(Effect.map((current) => current.customFrontend)),
      frontend.choose,
    );

    const checkForUpdatesClick = () => {
      runMenuEffect(
        "check-for-updates",
        handleCheckForUpdatesMenuClick(() => currentTranslate),
      );
    };
    const settingsClick = () => {
      runMenuEffect("open-settings", dispatchMenuAction("open-settings"));
    };
    const pasteAsTextClick = (
      _item: Electron.MenuItem,
      _window: Electron.BaseWindow | undefined,
      event: Electron.KeyboardEvent,
    ) => {
      if (event.triggeredByAccelerator === true) {
        // Chromium pastes this chord itself except on macOS. Paste synchronously there:
        // a renderer round trip can land after the terminal's own clipboard read.
        if (environment.platform === "darwin") {
          runSync(electronMenu.pasteAndMatchStyle);
        }
        return;
      }
      runMenuEffect("paste-as-text", dispatchMenuAction("paste-as-text"));
    };
    const zoomClick = (direction: DesktopWindow.MainWindowZoomDirection) => () => {
      runMenuEffect(`zoom-${direction}`, zoomMainWindow(direction));
    };
    const mainContentsClick = (command: DesktopWindow.MainWindowContentsCommand) => () => {
      runMenuEffect(command, runMainContentsCommand(command));
    };
    const template: Electron.MenuItemConstructorOptions[] = [];

    if (environment.platform === "darwin") {
      template.push({
        label: environment.displayName,
        submenu: [
          { role: "about", label: t("menu.about", { name: environment.displayName }) },
          {
            label: t("menu.checkForUpdates"),
            click: checkForUpdatesClick,
          },
          { type: "separator" },
          {
            label: t("menu.settings"),
            accelerator: "CmdOrCtrl+,",
            click: settingsClick,
          },
          { type: "separator" },
          { role: "services", label: t("menu.services") },
          { type: "separator" },
          { role: "hide", label: t("menu.hide", { name: environment.displayName }) },
          { role: "hideOthers", label: t("menu.hideOthers") },
          { role: "unhide", label: t("menu.showAll") },
          { type: "separator" },
          { role: "quit", label: t("menu.quitApp", { name: environment.displayName }) },
        ],
      });
    }

    template.push(
      {
        label: t("menu.file"),
        submenu: [
          ...(environment.platform === "darwin"
            ? []
            : [
                {
                  label: t("menu.settings"),
                  accelerator: "CmdOrCtrl+,",
                  click: settingsClick,
                },
                { type: "separator" as const },
              ]),
          {
            label: t("menu.closeDeveloperTools"),
            accelerator: "CmdOrCtrl+W",
            visible: false,
            click: () => {
              Electron.webContents
                .getAllWebContents()
                .find((contents) => !contents.isDestroyed() && contents.isDevToolsFocused())
                ?.closeDevTools();
            },
          },
          // Cmd/Ctrl+W belongs to the renderer's tab close; it must never close the window.
          environment.platform === "darwin"
            ? { label: t("menu.closeWindow"), click: (_item, window) => window?.close() }
            : {
                role: "quit",
                label: t("desktop.tray.quit"),
              },
        ],
      },
      {
        label: t("menu.edit"),
        submenu: [
          { role: "undo", label: t("menu.undo") },
          { role: "redo", label: t("menu.redo") },
          { type: "separator" },
          { role: "cut", label: t("menu.cut") },
          { role: "copy", label: t("menu.copy") },
          { role: "paste", label: t("menu.paste") },
          {
            label: t("menu.pasteAsText"),
            accelerator: "CmdOrCtrl+Shift+V",
            click: pasteAsTextClick,
          },
          { role: "delete", label: t("menu.delete") },
          { type: "separator" },
          { role: "selectAll", label: t("menu.selectAll") },
          ...(environment.platform === "darwin"
            ? [
                { type: "separator" as const },
                {
                  label: t("menu.speech"),
                  submenu: [
                    { role: "startSpeaking" as const, label: t("menu.startSpeaking") },
                    { role: "stopSpeaking" as const, label: t("menu.stopSpeaking") },
                  ],
                },
              ]
            : []),
        ],
      },
      {
        label: t("menu.view"),
        submenu: [
          /* Native reload/DevTools/zoom roles target focused guests; these commands must target the app. */
          {
            label: t("menu.reload"),
            accelerator: "CmdOrCtrl+R",
            click: mainContentsClick("reload"),
          },
          {
            label: t("menu.forceReload"),
            accelerator: "Shift+CmdOrCtrl+R",
            click: mainContentsClick("forceReload"),
          },
          {
            label: t("menu.toggleDeveloperTools"),
            accelerator: environment.platform === "darwin" ? "Alt+Command+I" : "Ctrl+Shift+I",
            click: mainContentsClick("toggleDevTools"),
          },
          ...(environment.isDevelopment
            ? [
                {
                  label: m(msg("Use Custom Frontend…")),
                  click: () => runMenuEffect("use-custom-frontend", chooseFrontend),
                },
                ...(source
                  ? [
                      { label: source.replaceAll("&", "&&"), enabled: false },
                      ...(!active
                        ? [{ label: m(msg("Saved frontend unavailable")), enabled: false }]
                        : []),
                      {
                        label: m(msg("Restore Default Frontend")),
                        click: () => runMenuEffect("restore-frontend", frontend.restore),
                      },
                    ]
                  : []),
              ]
            : []),
          { type: "separator" },
          { label: t("menu.actualSize"), accelerator: "CmdOrCtrl+0", click: zoomClick("reset") },
          { label: t("menu.zoomIn"), accelerator: "CmdOrCtrl+=", click: zoomClick("in") },
          {
            label: t("menu.zoomIn"),
            accelerator: "CmdOrCtrl+Plus",
            visible: false,
            click: zoomClick("in"),
          },
          ...(environment.platform === "darwin"
            ? [
                {
                  label: t("menu.zoomIn"),
                  accelerator: "CmdOrCtrl+Shift+=",
                  visible: false,
                  click: zoomClick("in"),
                },
              ]
            : []),
          { label: t("menu.zoomOut"), accelerator: "CmdOrCtrl+-", click: zoomClick("out") },
          // Keypad codes do not match number-row accelerators.
          {
            label: t("menu.actualSize"),
            accelerator: "CmdOrCtrl+num0",
            visible: false,
            click: zoomClick("reset"),
          },
          {
            label: t("menu.zoomIn"),
            accelerator: "CmdOrCtrl+numadd",
            visible: false,
            click: zoomClick("in"),
          },
          {
            label: t("menu.zoomOut"),
            accelerator: "CmdOrCtrl+numsub",
            visible: false,
            click: zoomClick("out"),
          },
          { type: "separator" },
          { role: "togglefullscreen", label: t("menu.toggleFullScreen") },
        ],
      },
      {
        role: "windowMenu",
        label: t("menu.window"),
        submenu: [
          // The minimize role registers Ctrl+M off macOS, taking it from user keybindings.
          environment.platform === "darwin"
            ? { role: "minimize", label: t("menu.minimize") }
            : {
                label: t("menu.minimize"),
                click: (_item, window) => window?.minimize(),
              },
          // Electron's zoom role does nothing off macOS.
          ...(environment.platform === "darwin"
            ? [
                {
                  role: "zoom" as const,
                  label: m(msg({ context: "Window menu item, resizes the window" })`Zoom`),
                },
                { type: "separator" as const },
                { role: "front" as const, label: t("menu.bringAllToFront") },
              ]
            : []),
        ],
      },
      {
        role: "help",
        label: t("menu.help"),
        submenu: [
          {
            label: t("menu.checkForUpdates"),
            click: checkForUpdatesClick,
          },
        ],
      },
    );

    yield* electronMenu.setApplicationMenu(template);
    menuLanguage = language;
    currentTranslate = t;
  });

  const applySavedLanguage = Effect.gen(function* () {
    const preferences = Option.getOrElse(yield* clientSettings.get, () => DEFAULT_CLIENT_SETTINGS);
    yield* applyLanguage(
      resolveLanguage(preferences.languagePreference, [yield* electronApp.systemLocale]),
    );
  }).pipe(Effect.ignore);

  const configure = Effect.gen(function* () {
    const settings = yield* clientSettings.get;
    yield* syncLanguage(
      Option.getOrElse(settings, () => DEFAULT_CLIENT_SETTINGS),
      true,
    );
  }).pipe(Effect.withSpan("desktop.menu.configure"));
  yield* frontend.onChange(() => runMenuEffect("custom-frontend", configure));

  return DesktopApplicationMenu.of({
    configure,
    syncLanguage,
    applySavedLanguage,
  });
});

export const layer = Layer.effect(DesktopApplicationMenu, make);
