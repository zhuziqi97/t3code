import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import type {
  DesktopUpdateActionResult,
  DesktopUpdateCheckResult,
  DesktopUpdateState,
} from "@t3tools/contracts/ipc";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as Electron from "electron";
import { vi } from "vite-plus/test";

vi.mock("electron", () => ({
  webContents: { getAllWebContents: vi.fn(() => []), getFocusedWebContents: vi.fn() },
}));

import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronMenu from "../electron/ElectronMenu.ts";
import * as DesktopCustomFrontend from "../app/DesktopCustomFrontend.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopApplicationMenu from "./DesktopApplicationMenu.ts";
import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopUpdates from "../updates/DesktopUpdates.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import { createInitialDesktopUpdateState } from "../updates/updateMachine.ts";
import * as DesktopWindow from "./DesktopWindow.ts";

const environmentInput = {
  dirname: "/repo/apps/desktop/dist-electron",
  homeDirectory: "/Users/alice",
  platform: "linux",
  processArch: "arm64",
  appVersion: "1.2.3",
  appPath: "/repo",
  isPackaged: false,
  resourcesPath: "/repo/resources",
  runningUnderArm64Translation: false,
} satisfies DesktopEnvironment.MakeDesktopEnvironmentInput;

const layerElectronApp = Layer.succeed(ElectronApp.ElectronApp, {
  metadata: Effect.die("unexpected metadata read"),
  systemLocale: Effect.succeed("en-US"),
  preferredSystemLanguages: Effect.succeed(["en-US"]),
  whenReady: Effect.void,
  requestSingleInstanceLock: () => Effect.succeed(true),
  quit: Effect.void,
  exit: () => Effect.void,
  relaunch: () => Effect.void,
  setPath: () => Effect.void,
  setName: () => Effect.void,
  setAboutPanelOptions: () => Effect.void,
  setAppUserModelId: () => Effect.void,
  getAppMetrics: Effect.succeed([]),
  setDockIcon: () => Effect.void,
  appendCommandLineSwitch: () => Effect.void,
  onBeforeQuitForUpdate: () => Effect.void,
  removeCommandLineSwitch: () => Effect.void,
  on: () => Effect.void,
} satisfies ElectronApp.ElectronApp["Service"]);

interface MenuServices {
  readonly checkResult?: DesktopUpdateCheckResult;
  readonly shownMessageBox?: Deferred.Deferred<Electron.MessageBoxOptions>;
}

const layerElectronDialog = ({ shownMessageBox }: MenuServices) =>
  Layer.succeed(ElectronDialog.ElectronDialog, {
    pickFolder: () => Effect.succeedNone,
    pickFiles: () => Effect.succeed([]),
    showMessageBox: (options) =>
      (shownMessageBox ? Deferred.succeed(shownMessageBox, options) : Effect.void).pipe(
        Effect.as({ response: options.cancelId ?? 0, checkboxChecked: false }),
      ),
    showMessageBoxSync: (options) => Effect.succeed(options.cancelId ?? 0),
    showErrorBox: () => Effect.void,
  } satisfies ElectronDialog.ElectronDialog["Service"]);

const layerDesktopUpdates = ({ checkResult }: MenuServices) =>
  Layer.succeed(DesktopUpdates.DesktopUpdates, {
    getState: Effect.die("unexpected getState"),
    isActionActive: Effect.succeed(false),
    isInstallActive: Effect.succeed(false),
    subscribe: Effect.die("unexpected subscribe"),
    emitState: Effect.void,
    disabledReason: Effect.succeedNone,
    configure: Effect.void,
    setChannel: () => Effect.die("unexpected setChannel"),
    check: () => (checkResult ? Effect.succeed(checkResult) : Effect.die("unexpected check")),
    download: Effect.die("unexpected download"),
    install: Effect.die("unexpected install"),
    installConfirmed: () => Effect.die("unexpected installConfirmed"),
    installPrepared: () => Effect.die("unexpected installPrepared"),
  } satisfies DesktopUpdates.DesktopUpdates["Service"]);

const layerDesktopWindow = (selectedAction: Deferred.Deferred<string>) =>
  Layer.succeed(DesktopWindow.DesktopWindow, {
    createMain: Effect.die("unexpected createMain"),
    ensureMain: Effect.die("unexpected ensureMain"),
    revealOrCreateMain: Effect.die("unexpected revealOrCreateMain"),
    activate: Effect.void,
    createMainIfBackendReady: Effect.void,
    showConnectingSplash: Effect.void,
    handleBackendReady: () => Effect.void,
    handleBackendNotReady: Effect.void,
    flushMainWindowBounds: Effect.void,
    prepareCaptureReveal: Effect.void,
    dispatchMenuAction: (action) => Deferred.succeed(selectedAction, action).pipe(Effect.asVoid),
    dispatchSnapShotEvent: () => Effect.void,
    allowThreadPopout: () => Effect.void,
    revealThreadPopout: () => Effect.void,
    threadPopout: () => Effect.succeedNone,
    zoomMain: (direction) =>
      Deferred.succeed(selectedAction, `zoom-${direction}`).pipe(Effect.asVoid),
    runMainContentsCommand: (command) =>
      Deferred.succeed(selectedAction, `main-${command}`).pipe(Effect.asVoid),
    syncAppearance: Effect.void,
  } satisfies DesktopWindow.DesktopWindow["Service"]);

const layerElectronMenu = (
  applicationMenuTemplate: Deferred.Deferred<readonly Electron.MenuItemConstructorOptions[]>,
  platform: NodeJS.Platform,
) =>
  Layer.effect(
    ElectronMenu.ElectronMenu,
    ElectronMenu.make.pipe(
      Effect.map((menu) => ({
        ...menu,
        setApplicationMenu: (template: readonly Electron.MenuItemConstructorOptions[]) =>
          Deferred.succeed(applicationMenuTemplate, template).pipe(Effect.asVoid),
      })),
    ),
  ).pipe(Layer.provide(Layer.succeed(HostProcess.Platform, platform)));

const configureMenu = (
  selectedAction: Deferred.Deferred<string>,
  applicationMenuTemplate: Deferred.Deferred<readonly Electron.MenuItemConstructorOptions[]>,
  environment: Partial<DesktopEnvironment.MakeDesktopEnvironmentInput> = {},
  services: MenuServices = {},
) =>
  Effect.gen(function* () {
    const menu = yield* DesktopApplicationMenu.DesktopApplicationMenu;
    yield* menu.configure;
  }).pipe(
    Effect.provide(
      DesktopApplicationMenu.layer.pipe(
        Layer.provideMerge(
          layerElectronMenu(
            applicationMenuTemplate,
            environment.platform ?? environmentInput.platform,
          ),
        ),
        Layer.provideMerge(DesktopCustomFrontend.layer),
        Layer.provideMerge(layerDesktopWindow(selectedAction)),
        Layer.provideMerge(DesktopAppSettings.layerTest()),
        Layer.provideMerge(ElectronShell.layer),
        Layer.provideMerge(NodeServices.layer),
        Layer.provideMerge(
          ElectronWindow.layer.pipe(
            Layer.provide(
              Layer.succeed(
                HostProcess.Platform,
                environment.platform ?? environmentInput.platform,
              ),
            ),
          ),
        ),
        Layer.provideMerge(layerDesktopUpdates(services)),
        Layer.provideMerge(layerElectronDialog(services)),
        Layer.provideMerge(layerElectronApp),
        Layer.provideMerge(DesktopClientSettings.layerTest()),
        Layer.provideMerge(
          DesktopEnvironment.layer({ ...environmentInput, ...environment }).pipe(
            Layer.provide(Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({}))),
          ),
        ),
      ),
    ),
  );

const checkForUpdatesFromMacMenu = (state: Partial<DesktopUpdateState>) =>
  Effect.gen(function* () {
    const applicationMenuTemplate =
      yield* Deferred.make<readonly Electron.MenuItemConstructorOptions[]>();
    const shownMessageBox = yield* Deferred.make<Electron.MessageBoxOptions>();
    yield* configureMenu(
      yield* Deferred.make<string>(),
      applicationMenuTemplate,
      { platform: "darwin" },
      {
        checkResult: {
          checked: true,
          state: {
            ...createInitialDesktopUpdateState(
              "0.1.5",
              { hostArch: "arm64", appArch: "arm64", runningUnderArm64Translation: false },
              "latest",
            ),
            enabled: true,
            ...state,
          },
        },
        shownMessageBox,
      },
    );

    const appMenu = (yield* Deferred.await(applicationMenuTemplate))[0];
    if (!Array.isArray(appMenu?.submenu)) {
      throw new Error("Expected the macOS app menu submenu to be an array.");
    }
    const checkForUpdates = appMenu.submenu.find((item) => item.label === "Check for Updates...");
    if (typeof checkForUpdates?.click !== "function") {
      throw new Error("Expected Check for Updates... menu item to have a click handler.");
    }

    // Every stub completes synchronously, so the menu action has finished when click returns.
    checkForUpdates.click(
      {} as Electron.MenuItem,
      {} as Electron.BrowserWindow,
      {} as KeyboardEvent,
    );
    const dialog = yield* Deferred.poll(shownMessageBox);
    if (Option.isNone(dialog)) {
      throw new Error("Check for Updates... finished without showing any dialog.");
    }
    return yield* dialog.value;
  });

const pressPasteAsText = (
  template: readonly Electron.MenuItemConstructorOptions[],
): ((focused: object) => void) => {
  const editMenu = template.find((item) => item.label === "Edit");
  if (!Array.isArray(editMenu?.submenu)) {
    throw new Error("Expected Edit menu submenu to be an array.");
  }
  const pasteAsTextItem = editMenu.submenu.find((item) => item.label === "Paste as Text");
  assert.equal(pasteAsTextItem?.accelerator, "CmdOrCtrl+Shift+V");
  const click = pasteAsTextItem?.click;
  if (typeof click !== "function") {
    throw new Error("Expected Paste as Text menu item to have a click handler.");
  }
  return (focused) => {
    using _focused = vi
      .spyOn(Electron.webContents, "getFocusedWebContents")
      .mockReturnValue(focused as Electron.WebContents);
    click({} as Electron.MenuItem, undefined, {
      triggeredByAccelerator: true,
    } as unknown as KeyboardEvent);
  };
};

describe("DesktopApplicationMenu", () => {
  it.effect("keeps display branding in the macOS application menu", () =>
    Effect.gen(function* () {
      const selectedAction = yield* Deferred.make<string>();
      const applicationMenuTemplate =
        yield* Deferred.make<readonly Electron.MenuItemConstructorOptions[]>();

      yield* configureMenu(selectedAction, applicationMenuTemplate, {
        platform: "darwin",
        appVersion: "0.0.43-nightly.20260929.2428",
      });

      const template = yield* Deferred.await(applicationMenuTemplate);
      const applicationMenu = template[0];
      assert.isDefined(applicationMenu);
      assert.equal(applicationMenu.label, "C3 Code (Nightly)");
      if (!Array.isArray(applicationMenu.submenu)) {
        throw new Error("Expected application menu submenu to be an array.");
      }
      assert.equal(
        applicationMenu.submenu.find((item) => item.role === "about")?.label,
        "About C3 Code (Nightly)",
      );
      assert.equal(
        applicationMenu.submenu.find((item) => item.role === "hide")?.label,
        "Hide C3 Code (Nightly)",
      );
      assert.equal(
        applicationMenu.submenu.find((item) => item.role === "quit")?.label,
        "Quit C3 Code (Nightly)",
      );
    }),
  );

  it.effect("installs the native menu and routes Settings through DesktopWindow", () =>
    Effect.gen(function* () {
      const selectedAction = yield* Deferred.make<string>();
      const applicationMenuTemplate =
        yield* Deferred.make<readonly Electron.MenuItemConstructorOptions[]>();

      yield* configureMenu(selectedAction, applicationMenuTemplate);

      const template = yield* Deferred.await(applicationMenuTemplate);
      const fileMenu = template.find((item) => item.label === "File");
      assert.isDefined(fileMenu);
      if (!Array.isArray(fileMenu.submenu)) {
        throw new Error("Expected File menu submenu to be an array.");
      }
      const settingsItem = fileMenu.submenu.find((item) => item.label === "Settings...");
      assert.isDefined(settingsItem);
      const settingsClick = settingsItem.click;
      if (typeof settingsClick !== "function") {
        throw new Error("Expected Settings menu item to have a click handler.");
      }

      settingsClick({} as Electron.MenuItem, {} as Electron.BrowserWindow, {} as KeyboardEvent);
      assert.equal(yield* Deferred.await(selectedAction), "open-settings");
    }),
  );

  it.effect("owns Paste as Text and routes it through the renderer", () =>
    Effect.gen(function* () {
      const selectedAction = yield* Deferred.make<string>();
      const applicationMenuTemplate =
        yield* Deferred.make<readonly Electron.MenuItemConstructorOptions[]>();

      yield* configureMenu(selectedAction, applicationMenuTemplate);

      const template = yield* Deferred.await(applicationMenuTemplate);
      const editMenu = template.find((item) => item.label === "Edit");
      assert.isDefined(editMenu);
      if (!Array.isArray(editMenu.submenu)) {
        throw new Error("Expected Edit menu submenu to be an array.");
      }
      const pasteAsTextItem = editMenu.submenu.find((item) => item.label === "Paste as Text");
      assert.isDefined(pasteAsTextItem);
      assert.equal(pasteAsTextItem.accelerator, "CmdOrCtrl+Shift+V");
      if (typeof pasteAsTextItem.click !== "function") {
        throw new Error("Expected Paste as Text menu item to have a click handler.");
      }

      pasteAsTextItem.click(
        {} as Electron.MenuItem,
        {} as Electron.BrowserWindow,
        {} as KeyboardEvent,
      );
      assert.equal(yield* Deferred.await(selectedAction), "paste-as-text");
    }),
  );

  it.effect.each(["linux"] as const)(
    "leaves the %s accelerator to Chromium instead of injecting a paste",
    (platform) =>
      Effect.gen(function* () {
        const selectedAction = yield* Deferred.make<string>();
        const applicationMenuTemplate =
          yield* Deferred.make<readonly Electron.MenuItemConstructorOptions[]>();

        yield* configureMenu(selectedAction, applicationMenuTemplate, { platform });

        const focused = { isDestroyed: () => false, pasteAndMatchStyle: vi.fn() };
        pressPasteAsText(yield* Deferred.await(applicationMenuTemplate))(focused);
        assert.equal(focused.pasteAndMatchStyle.mock.calls.length, 0);
        assert.isFalse(yield* Deferred.isDone(selectedAction));
      }),
  );

  it.effect("pastes natively and synchronously for the macOS accelerator", () =>
    Effect.gen(function* () {
      const selectedAction = yield* Deferred.make<string>();
      const applicationMenuTemplate =
        yield* Deferred.make<readonly Electron.MenuItemConstructorOptions[]>();

      yield* configureMenu(selectedAction, applicationMenuTemplate, { platform: "darwin" });
      const press = pressPasteAsText(yield* Deferred.await(applicationMenuTemplate));

      const host = { isDestroyed: () => false, pasteAndMatchStyle: vi.fn() };
      press(host);
      assert.equal(host.pasteAndMatchStyle.mock.calls.length, 1);

      // Electron reports a mounted preview guest as focused while the host's composer has focus.
      const guest = {
        isDestroyed: () => false,
        pasteAndMatchStyle: vi.fn(),
        hostWebContents: host,
      };
      press(guest);
      assert.equal(host.pasteAndMatchStyle.mock.calls.length, 2);
      assert.equal(guest.pasteAndMatchStyle.mock.calls.length, 0);
      assert.isFalse(yield* Deferred.isDone(selectedAction));
    }),
  );

  it.effect("registers macOS command-plus once and routes it through main-window zoom", () =>
    Effect.gen(function* () {
      const selectedAction = yield* Deferred.make<string>();
      const applicationMenuTemplate =
        yield* Deferred.make<readonly Electron.MenuItemConstructorOptions[]>();

      yield* configureMenu(selectedAction, applicationMenuTemplate, { platform: "darwin" });

      const template = yield* Deferred.await(applicationMenuTemplate);
      const viewMenu = template.find((item) => item.label === "View");
      assert.isDefined(viewMenu);
      if (!Array.isArray(viewMenu.submenu)) {
        throw new Error("Expected View menu submenu to be an array.");
      }

      assert.isUndefined(
        viewMenu.submenu.find((item) =>
          ["zoom", "reload", "devtools"].some((role) => item.role?.toLowerCase().includes(role)),
        ),
      );

      const shiftedEqual = viewMenu.submenu.filter(
        (item) => item.accelerator === "CmdOrCtrl+Shift+=",
      );
      assert.lengthOf(shiftedEqual, 1);
      assert.lengthOf(
        viewMenu.submenu.filter((item) => item.accelerator === "CmdOrCtrl+numadd"),
        1,
      );
      const zoomIn = shiftedEqual[0];
      assert.isDefined(zoomIn);
      assert.isFalse(zoomIn.visible);
      if (typeof zoomIn.click !== "function") {
        throw new Error("Expected Zoom In menu item to have a click handler.");
      }

      zoomIn.click({} as Electron.MenuItem, {} as Electron.BrowserWindow, {} as KeyboardEvent);
      assert.equal(yield* Deferred.await(selectedAction), "zoom-in");
    }),
  );

  it.effect("never binds Cmd/Ctrl+W to closing the window", () =>
    Effect.gen(function* () {
      for (const platform of ["darwin", "linux", "win32"] as const) {
        const applicationMenuTemplate =
          yield* Deferred.make<readonly Electron.MenuItemConstructorOptions[]>();
        yield* configureMenu(yield* Deferred.make<string>(), applicationMenuTemplate, {
          platform,
        });

        const items: Electron.MenuItemConstructorOptions[] = [];
        const collect = (template: readonly Electron.MenuItemConstructorOptions[]) => {
          for (const item of template) {
            items.push(item);
            if (Array.isArray(item.submenu)) collect(item.submenu);
          }
        };
        collect(yield* Deferred.await(applicationMenuTemplate));

        assert.isUndefined(
          items.find((item) => item.role === "close"),
          platform,
        );
        // Electron's default windowMenu submenu includes a close role.
        assert.isUndefined(
          items.find((item) => item.role === "windowMenu" && item.submenu === undefined),
          platform,
        );
        const closeTools = items.find((item) => item.accelerator === "CmdOrCtrl+W");
        assert.equal(closeTools?.label, "Close Developer Tools", platform);
        assert.isFunction(closeTools?.click);
        const appContents = {
          isDestroyed: () => false,
          isDevToolsFocused: () => false,
          closeDevTools: vi.fn(),
        };
        const inspectedContents = {
          ...appContents,
          isDevToolsFocused: () => true,
          closeDevTools: vi.fn(),
        };
        using allContents = vi
          .spyOn(Electron.webContents, "getAllWebContents")
          .mockReturnValue([
            appContents as unknown as Electron.WebContents,
            inspectedContents as unknown as Electron.WebContents,
          ]);
        closeTools?.click?.({} as Electron.MenuItem, undefined, {} as KeyboardEvent);
        assert.equal(inspectedContents.closeDevTools.mock.calls.length, 1);
        assert.equal(appContents.closeDevTools.mock.calls.length, 0);

        allContents.mockReturnValue([appContents as unknown as Electron.WebContents]);
        closeTools?.click?.({} as Electron.MenuItem, undefined, {} as KeyboardEvent);
        assert.equal(appContents.closeDevTools.mock.calls.length, 0);
      }
    }),
  );
  it.effect("never binds Ctrl+M to minimizing the window off macOS", () =>
    Effect.gen(function* () {
      for (const platform of ["linux", "win32"] as const) {
        const applicationMenuTemplate =
          yield* Deferred.make<readonly Electron.MenuItemConstructorOptions[]>();
        yield* configureMenu(yield* Deferred.make<string>(), applicationMenuTemplate, {
          platform,
        });

        const items: Electron.MenuItemConstructorOptions[] = [];
        const collect = (template: readonly Electron.MenuItemConstructorOptions[]) => {
          for (const item of template) {
            items.push(item);
            if (Array.isArray(item.submenu)) collect(item.submenu);
          }
        };
        collect(yield* Deferred.await(applicationMenuTemplate));

        // Electron's minimize role registers CmdOrCtrl+M unless told not to.
        assert.isUndefined(
          items.find((item) => item.role === "minimize" && item.registerAccelerator !== false),
          platform,
        );
        assert.isUndefined(
          items.find((item) => item.accelerator?.toLowerCase().endsWith("+m")),
          platform,
        );
      }
    }),
  );

  it.effect("tells the user which update the menu check found", () =>
    Effect.gen(function* () {
      const dialog = yield* checkForUpdatesFromMacMenu({
        status: "available",
        availableVersion: "0.1.7",
      });
      assert.include(`${dialog.title ?? ""} ${dialog.message} ${dialog.detail ?? ""}`, "0.1.7");
    }),
  );

  it.effect(
    "prompts for explicit confirmation in the native menu before calling version-bound installConfirmed on staged Convene AppImage updates",
    () =>
      Effect.gen(function* () {
        const downloadedState: DesktopUpdateState = {
          ...createInitialDesktopUpdateState(
            "0.1.18-2",
            { hostArch: "x64", appArch: "x64", runningUnderArm64Translation: false },
            "latest",
          ),
          enabled: true,
          status: "downloaded",
          availableVersion: "0.1.18-3",
          downloadedVersion: "0.1.18-3",
          downloadPercent: 100,
          convene: {
            baseUrl: "https://platform.example/prefix",
            currentBuildId: "old-build",
            releaseVersion: "0.1.18-3",
            releaseBuildId: "new-build",
            relation: "newer",
            downloadUrl:
              "https://platform.example/prefix/downloads/file/versions/0.1.18-3/new-build/linux-x64/C3-Code.AppImage",
            downloadsUrl: "https://platform.example/prefix/help/t3code",
            helpUrl: "https://platform.example/prefix/help/t3code",
            appImageDeltaPilot: true,
          },
        };
        const installedState: DesktopUpdateState = {
          ...downloadedState,
          status: "up-to-date",
          availableVersion: null,
          downloadedVersion: null,
          downloadPercent: null,
          message:
            "Update 0.1.18-3 has been applied to the AppImage. Quit and reopen C3 Code to finish updating.",
        };
        const availableState: DesktopUpdateState = {
          ...downloadedState,
          status: "available",
          downloadedVersion: null,
          downloadPercent: null,
        };

        const runLinuxMenuUpdate = (args: {
          readonly initial: DesktopUpdateState;
          readonly responses: Array<number>;
          readonly language?: "zh";
          readonly onInstallConfirmed?: (version: string) => DesktopUpdateActionResult;
        }) =>
          Effect.gen(function* () {
            const dialogs: Array<Electron.MessageBoxOptions> = [];
            const confirmedVersions: Array<string> = [];
            const applicationMenuTemplate =
              yield* Deferred.make<readonly Electron.MenuItemConstructorOptions[]>();
            const updatesLayer = Layer.succeed(DesktopUpdates.DesktopUpdates, {
              getState: Effect.succeed(args.initial),
              isActionActive: Effect.succeed(false),
              isInstallActive: Effect.succeed(false),
              subscribe: Effect.die("unexpected subscribe"),
              emitState: Effect.void,
              disabledReason: Effect.succeedNone,
              configure: Effect.void,
              setChannel: () => Effect.die("unexpected setChannel"),
              check: () => Effect.succeed({ checked: true, state: args.initial }),
              download: Effect.succeed({
                accepted: true,
                completed: true,
                state: downloadedState,
              }),
              install: Effect.die("unexpected unversioned install"),
              installConfirmed: (version) =>
                Effect.sync(() => {
                  confirmedVersions.push(version);
                  return (
                    args.onInstallConfirmed?.(version) ?? {
                      accepted: true,
                      completed: true,
                      state: installedState,
                    }
                  );
                }),
              installPrepared: () => Effect.die("unexpected remote/recovery installPrepared"),
            } satisfies DesktopUpdates.DesktopUpdates["Service"]);
            const dialogLayer = Layer.mock(ElectronDialog.ElectronDialog)({
              showMessageBox: (options) =>
                Effect.sync(() => {
                  dialogs.push(options);
                  return {
                    response: args.responses.shift() ?? options.cancelId ?? 1,
                    checkboxChecked: false,
                  };
                }),
              showMessageBoxSync: (options) => Effect.succeed(options.cancelId ?? 0),
              showErrorBox: () => Effect.void,
            });

            yield* DesktopApplicationMenu.DesktopApplicationMenu.pipe(
              Effect.flatMap((menu) => menu.configure),
              Effect.provide(
                DesktopApplicationMenu.layer.pipe(
                  Layer.provideMerge(layerElectronMenu(applicationMenuTemplate, "linux")),
                  Layer.provideMerge(DesktopCustomFrontend.layer),
                  Layer.provideMerge(layerDesktopWindow(yield* Deferred.make<string>())),
                  Layer.provideMerge(DesktopAppSettings.layerTest()),
                  Layer.provideMerge(ElectronShell.layer),
                  Layer.provideMerge(NodeServices.layer),
                  Layer.provideMerge(
                    ElectronWindow.layer.pipe(
                      Layer.provide(Layer.succeed(HostProcess.Platform, "linux")),
                    ),
                  ),
                  Layer.provideMerge(updatesLayer),
                  Layer.provideMerge(dialogLayer),
                  Layer.provideMerge(layerElectronApp),
                  Layer.provideMerge(
                    DesktopClientSettings.layerTest(
                      args.language
                        ? Option.some({
                            ...DEFAULT_CLIENT_SETTINGS,
                            languagePreference: args.language,
                          })
                        : Option.none(),
                    ),
                  ),
                  Layer.provideMerge(
                    DesktopEnvironment.layer({ ...environmentInput, platform: "linux" }).pipe(
                      Layer.provide(
                        Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({})),
                      ),
                    ),
                  ),
                ),
              ),
            );

            const template = yield* Deferred.await(applicationMenuTemplate);
            const allItems: Array<Electron.MenuItemConstructorOptions> = [];
            const collect = (items: readonly Electron.MenuItemConstructorOptions[]) => {
              for (const item of items) {
                allItems.push(item);
                if (Array.isArray(item.submenu)) collect(item.submenu);
              }
            };
            collect(template);
            const checkLabel = args.language === "zh" ? "检查更新…" : "Check for Updates...";
            const checkItem = allItems.find((item) => item.label === checkLabel);
            assert.isFunction(checkItem?.click);
            checkItem!.click!(
              {} as Electron.MenuItem,
              {} as Electron.BrowserWindow,
              {} as KeyboardEvent,
            );
            return { dialogs, confirmedVersions };
          });

        // 1) User downloads from menu, then clicks "Later" on confirmation -> no install runs.
        const declined = yield* runLinuxMenuUpdate({
          initial: availableState,
          responses: [0, 1],
        });
        assert.equal(declined.dialogs.length, 2);
        assert.include(declined.dialogs[1]!.message, "0.1.18-3");
        assert.deepEqual(declined.dialogs[1]!.buttons, ["Install", "Later"]);
        assert.include(declined.dialogs[1]!.detail ?? "", "will not restart automatically");
        assert.deepEqual(declined.confirmedVersions, []);

        // 2) User confirms "Install" -> calls installConfirmed with exact version and shows completion notice (no restart claim).
        const accepted = yield* runLinuxMenuUpdate({
          initial: downloadedState,
          responses: [0, 0],
        });
        assert.equal(accepted.dialogs.length, 2);
        assert.deepEqual(accepted.dialogs[0]!.buttons, ["Install", "Later"]);
        assert.equal(accepted.dialogs[1]!.title, "Update installed");
        assert.include(accepted.dialogs[1]!.message, "Quit and reopen");
        assert.deepEqual(accepted.confirmedVersions, ["0.1.18-3"]);

        // 3) Re-checking after install reports the applied state with OK only (no Restart or Download).
        const afterInstall = yield* runLinuxMenuUpdate({
          initial: installedState,
          responses: [0],
        });
        assert.equal(afterInstall.dialogs.length, 1);
        assert.include(afterInstall.dialogs[0]!.message, "Quit and reopen");
        assert.deepEqual(afterInstall.dialogs[0]!.buttons, ["OK"]);
        assert.deepEqual(afterInstall.confirmedVersions, []);

        // 4) If version changed before confirmation, installConfirmed rejects and menu re-prompts for the new version.
        const newerState: DesktopUpdateState = {
          ...downloadedState,
          availableVersion: "0.1.18-4",
          downloadedVersion: "0.1.18-4",
        };
        const changed = yield* runLinuxMenuUpdate({
          initial: downloadedState,
          responses: [0, 1],
          onInstallConfirmed: (version) =>
            version === "0.1.18-3"
              ? { accepted: false, completed: false, state: newerState }
              : { accepted: true, completed: true, state: newerState },
        });
        assert.deepEqual(changed.confirmedVersions, ["0.1.18-3"]);
        assert.equal(changed.dialogs.length, 2);
        assert.include(changed.dialogs[1]!.message, "0.1.18-4");

        const localized = yield* runLinuxMenuUpdate({
          initial: downloadedState,
          responses: [0, 0],
          language: "zh",
        });
        assert.include(localized.dialogs[0]!.detail ?? "", "C3 Code 不会自动重启");
        assert.equal(localized.dialogs[1]!.title, "更新已安装");
        assert.equal(
          localized.dialogs[1]!.message,
          "AppImage 已更新至 0.1.18-3。退出并重新打开 C3 Code 后即可使用新版。",
        );
      }),
  );
});
