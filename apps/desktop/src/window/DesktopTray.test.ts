import { assert, describe, it } from "@effect/vitest";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as NodeEvents from "node:events";
import type * as Electron from "electron";
import { vi } from "vite-plus/test";

const native = vi.hoisted(() => ({
  fail: false,
  hostAvailable: true,
  hostLost: undefined as (() => void | Promise<void>) | undefined,
  trays: [] as Array<{
    destroyed: boolean;
    destroy: () => void;
    emit: (event: string) => boolean;
    menu: Electron.MenuItemConstructorOptions[];
  }>,
}));
vi.mock("./LinuxTrayHost.ts", () => ({
  LinuxTrayHost: class {
    constructor(onUnavailable: () => void | Promise<void>) {
      native.hostLost = onUnavailable;
    }
    isAvailable = async () => native.hostAvailable;
    close() {}
  },
}));
vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    nativeImage: {
      createFromPath: () => ({
        isEmpty: () => false,
        resize() {
          return this;
        },
      }),
    },
    Menu: { buildFromTemplate: (template: Electron.MenuItemConstructorOptions[]) => template },
    Tray: class extends EventEmitter {
      destroyed = false;
      menu: Electron.MenuItemConstructorOptions[] = [];
      constructor() {
        super();
        if (native.fail) throw new Error("No tray host");
        native.trays.push(this);
      }
      isDestroyed() {
        return this.destroyed;
      }
      destroy() {
        this.destroyed = true;
      }
      setContextMenu(menu: Electron.MenuItemConstructorOptions[]) {
        this.menu = menu;
      }
      setToolTip() {}
    },
  };
});

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopTray from "./DesktopTray.ts";

function setup(
  platform: NodeJS.Platform,
  notice: Effect.Effect<void> = Effect.void,
  quitEffect: Effect.Effect<void> = Effect.void,
) {
  native.fail = false;
  native.hostAvailable = true;
  native.hostLost = undefined;
  native.trays = [];
  let response = 0;
  let notices = 0;
  let detail = "";
  let visible = true;
  const quit = vi.fn();
  const window = Object.assign(new NodeEvents.EventEmitter(), {
    isDestroyed: () => false,
    isVisible: () => visible,
    setSkipTaskbar: vi.fn(),
    minimize: vi.fn(),
    showInactive: vi.fn(() => {
      visible = true;
    }),
    hide: vi.fn(() => {
      visible = false;
    }),
  });
  const layer = DesktopTray.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
          platform,
          displayName: "T3 Code for Convene",
        } as DesktopEnvironment.DesktopEnvironment["Service"]),
        Layer.succeed(DesktopAssets.DesktopAssets, {
          iconPaths: Effect.succeed({
            png: Option.some("/mock/icon.png"),
            ico: Option.some("/mock/icon.ico"),
            icns: Option.none<string>(),
          }),
          resolveResourcePath: () => Effect.succeedNone,
        }),
        Layer.mock(ElectronApp.ElectronApp)({
          systemLocale: Effect.succeed("en-US"),
          quit: Effect.sync(quit).pipe(Effect.andThen(quitEffect)),
        }),
        Layer.mock(DesktopClientSettings.DesktopClientSettings)({
          get: Effect.succeedSome({ ...DEFAULT_CLIENT_SETTINGS, languagePreference: "en" }),
        }),
        Layer.mock(ElectronDialog.ElectronDialog)({
          showMessageBox: (options) =>
            Effect.sync(() => {
              notices += 1;
              detail = options.detail ?? "";
            }).pipe(
              Effect.andThen(notice),
              Effect.map(() => ({ response, checkboxChecked: false })),
            ),
        }),
        DesktopAppSettings.layerTest(),
        DesktopState.layer,
      ),
    ),
  );
  return {
    layer,
    window,
    quit,
    choose: (value: number) => {
      response = value;
    },
    notices: () => notices,
    detail: () => detail,
  };
}

describe("DesktopTray", () => {
  it.effect.each(["linux", "win32", "darwin"] satisfies NodeJS.Platform[])(
    "keeps the desktop alive with a recoverable window on %s, then reopens and explicitly quits",
    (platform) =>
      Effect.gen(function* () {
        const quitSeen = yield* Deferred.make<void>();
        const h = setup(
          platform,
          Effect.void,
          Deferred.succeed(quitSeen, undefined).pipe(Effect.asVoid),
        );
        yield* Effect.scoped(
          Effect.gen(function* () {
            const service = yield* DesktopTray.DesktopTray;
            const settings = yield* DesktopAppSettings.DesktopAppSettings;
            let opens = 0;
            yield* service.configure(() => {
              opens += 1;
            });
            yield* service.closeMain(h.window as unknown as Electron.BrowserWindow);
            assert.equal(h.notices(), 1);
            assert.isTrue((yield* settings.get).trayCloseNoticeShown);
            assert.equal(h.quit.mock.calls.length, 0);
            assert.equal(h.window.minimize.mock.calls.length, 0);
            assert.equal(h.window.hide.mock.calls.length, 1);
            assert.include(h.detail(), "tray or menu bar icon");
            yield* service.closeMain(h.window as unknown as Electron.BrowserWindow);
            assert.equal(h.notices(), 1);
            assert.equal(native.trays.length, 1);
            const tray = native.trays[0]!;
            tray.emit("click");
            assert.equal(opens, 1);
            // The native menu uses the same reopen callback, not a new desktop/server.
            tray.menu
              .find((entry) => entry.label === "Open C3 Code")
              ?.click?.(
                {} as Electron.MenuItem,
                {} as Electron.BaseWindow,
                {} as Electron.KeyboardEvent,
              );
            assert.equal(opens, 2);
            tray.menu
              .find((entry) => entry.label === "Quit C3 Code completely")
              ?.click?.(
                {} as Electron.MenuItem,
                {} as Electron.BaseWindow,
                {} as Electron.KeyboardEvent,
              );
            yield* Deferred.await(quitSeen);
            assert.equal(h.quit.mock.calls.length, 1);
          }).pipe(Effect.provide(h.layer)),
        );
        // The service owns and releases the native Tray for the application scope.
        assert.isTrue(native.trays[0]!.destroyed);
      }),
  );

  it.effect("keeps a Linux taskbar entry when the shell has no registered application icon", () =>
    Effect.gen(function* () {
      const h = setup("linux");
      native.hostAvailable = false;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const service = yield* DesktopTray.DesktopTray;
          yield* service.configure(() => {});
          yield* service.closeMain(h.window as unknown as Electron.BrowserWindow);
          assert.equal(h.window.hide.mock.calls.length, 0);
          assert.deepEqual(h.window.setSkipTaskbar.mock.calls, [[false]]);
          assert.equal(h.window.minimize.mock.calls.length, 1);
          assert.include(h.detail(), "taskbar");
          assert.isTrue(native.trays[0]!.destroyed);
          assert.lengthOf(native.trays, 2);
          h.choose(2);
          yield* service.closeMain(h.window as unknown as Electron.BrowserWindow);
          assert.equal(h.window.minimize.mock.calls.length, 1);
          assert.equal(h.quit.mock.calls.length, 0);
          h.choose(1);
          yield* service.closeMain(h.window as unknown as Electron.BrowserWindow);
          assert.equal(h.quit.mock.calls.length, 1);
          assert.equal(h.notices(), 3);
        }).pipe(Effect.provide(h.layer)),
      );
    }),
  );

  it.effect(
    "recovers from an initial tray failure and offers quit even after the first notice",
    () =>
      Effect.gen(function* () {
        const h = setup("linux");
        native.fail = true;
        yield* Effect.gen(function* () {
          const service = yield* DesktopTray.DesktopTray;
          yield* service.configure(() => {});
          const settings = yield* DesktopAppSettings.DesktopAppSettings;
          yield* settings.markTrayCloseNoticeShown;
          h.choose(2);
          yield* service.closeMain(h.window as unknown as Electron.BrowserWindow);
          assert.equal(h.notices(), 1);
          assert.equal(h.window.minimize.mock.calls.length, 0);
          native.fail = false;
          yield* service.recover;
          assert.lengthOf(native.trays, 1);
          yield* service.closeMain(h.window as unknown as Electron.BrowserWindow);
          assert.equal(h.window.hide.mock.calls.length, 1);
          assert.lengthOf(native.trays, 1);
        }).pipe(Effect.provide(h.layer));
      }),
  );

  it.effect("stops recovering the tray when disabled and restores it when enabled", () =>
    Effect.gen(function* () {
      const h = setup("linux");
      yield* Effect.gen(function* () {
        const service = yield* DesktopTray.DesktopTray;
        const state = yield* DesktopState.DesktopState;
        yield* service.configure(() => {});
        assert.isTrue(yield* Ref.get(state.closeToTray));
        yield* service.syncLanguage({ ...DEFAULT_CLIENT_SETTINGS, keepRunningInTray: false });
        assert.isFalse(yield* Ref.get(state.closeToTray));
        assert.isTrue(native.trays[0]!.destroyed);
        yield* service.recover;
        assert.lengthOf(native.trays, 1);
        yield* service.syncLanguage({ ...DEFAULT_CLIENT_SETTINGS, keepRunningInTray: true });
        assert.isTrue(yield* Ref.get(state.closeToTray));
        assert.lengthOf(native.trays, 2);
      }).pipe(Effect.provide(h.layer));
    }),
  );

  it.effect("restores a taskbar entry if Linux loses its tray while the window is hidden", () =>
    Effect.gen(function* () {
      const h = setup("linux");
      yield* Effect.scoped(
        Effect.gen(function* () {
          const service = yield* DesktopTray.DesktopTray;
          yield* service.configure(() => {});
          yield* service.closeMain(h.window as unknown as Electron.BrowserWindow);
          assert.equal(h.window.hide.mock.calls.length, 1);
          yield* Effect.promise(async () => native.hostLost!());
          assert.equal(h.window.showInactive.mock.calls.length, 1);
          assert.equal(h.window.minimize.mock.calls.length, 1);
          assert.deepEqual(h.window.setSkipTaskbar.mock.calls, [[false]]);
        }).pipe(Effect.provide(h.layer)),
      );
    }),
  );

  it.effect("does not reopen a hidden Linux window when the app is quitting", () =>
    Effect.gen(function* () {
      const h = setup("linux");
      yield* Effect.scoped(
        Effect.gen(function* () {
          const service = yield* DesktopTray.DesktopTray;
          const state = yield* DesktopState.DesktopState;
          yield* service.configure(() => {});
          yield* service.closeMain(h.window as unknown as Electron.BrowserWindow);
          yield* Ref.set(state.quitting, true);
          yield* Effect.promise(async () => native.hostLost!());
          assert.equal(h.window.showInactive.mock.calls.length, 0);
          assert.equal(h.window.minimize.mock.calls.length, 0);
        }).pipe(Effect.provide(h.layer)),
      );
    }),
  );

  it.effect("minimizes into the taskbar when a tray cannot be created", () =>
    Effect.gen(function* () {
      const h = setup("win32");
      native.fail = true;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const service = yield* DesktopTray.DesktopTray;
          yield* service.configure(() => {});
          yield* service.closeMain(h.window as unknown as Electron.BrowserWindow);
          assert.equal(h.window.hide.mock.calls.length, 0);
          assert.deepEqual(h.window.setSkipTaskbar.mock.calls, [[false]]);
          assert.equal(h.window.minimize.mock.calls.length, 1);
          assert.equal(h.quit.mock.calls.length, 0);
        }).pipe(Effect.provide(h.layer)),
      );
    }),
  );

  it.effect("does not conceal a window after quit begins while the first notice is open", () =>
    Effect.gen(function* () {
      const noticeOpen = yield* Deferred.make<void>();
      const dismiss = yield* Deferred.make<void>();
      const h = setup(
        "win32",
        Deferred.succeed(noticeOpen, undefined).pipe(Effect.andThen(Deferred.await(dismiss))),
      );
      yield* Effect.scoped(
        Effect.gen(function* () {
          const service = yield* DesktopTray.DesktopTray;
          const state = yield* DesktopState.DesktopState;
          yield* service.configure(() => {});
          const closed = yield* service
            .closeMain(h.window as unknown as Electron.BrowserWindow)
            .pipe(Effect.forkChild({ startImmediately: true }));
          yield* Deferred.await(noticeOpen);
          yield* service.closeMain(h.window as unknown as Electron.BrowserWindow);
          assert.equal(h.notices(), 1);
          yield* Ref.set(state.quitting, true);
          yield* Deferred.succeed(dismiss, undefined);
          yield* Fiber.join(closed);
          assert.equal(h.window.hide.mock.calls.length, 0);
          assert.equal(h.window.minimize.mock.calls.length, 0);
        }).pipe(Effect.provide(h.layer)),
      );
    }),
  );
});
