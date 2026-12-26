import * as MacPermissions from "./permissions/MacPermissions.ts";
import { handleStdioError } from "./app/stdioErrors.ts";

for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error) => handleStdioError(error, stream.fd));
}

import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Version output must flush before Electron exits, without acquiring the runtime.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as Electron from "electron";

import * as NetService from "@t3tools/shared/Net";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { WindowsPathRegistry, makeWindowsPathReader } from "@t3tools/shared/shell";

import * as DesktopIpc from "./ipc/DesktopIpc.ts";
import * as ElectronApp from "./electron/ElectronApp.ts";
import * as ElectronDialog from "./electron/ElectronDialog.ts";
import * as ElectronMenu from "./electron/ElectronMenu.ts";
import * as ElectronPowerMonitor from "./electron/ElectronPowerMonitor.ts";
import * as ElectronProtocol from "./electron/ElectronProtocol.ts";
import * as ElectronSafeStorage from "./electron/ElectronSafeStorage.ts";
import * as ElectronShell from "./electron/ElectronShell.ts";
import * as ElectronTheme from "./electron/ElectronTheme.ts";
import * as ElectronUpdater from "./electron/ElectronUpdater.ts";
import * as ElectronWindow from "./electron/ElectronWindow.ts";
import * as DesktopApp from "./app/DesktopApp.ts";
import { archivePreviousConveneState, migrateConveneHome } from "./app/DesktopConveneMigration.ts";
import * as DesktopAppActivation from "./app/DesktopAppActivation.ts";
import * as DesktopWebLinks from "./app/DesktopWebLinks.ts";
import * as DesktopAppIdentity from "./app/DesktopAppIdentity.ts";
import * as DesktopConnectionCatalogStore from "./app/DesktopConnectionCatalogStore.ts";
import * as DesktopConveneAccount from "./app/DesktopConveneAccount.ts";
import * as DesktopClerk from "./app/DesktopClerk.ts";
import * as DesktopCustomFrontend from "./app/DesktopCustomFrontend.ts";
import * as DesktopCliCommand from "./app/DesktopCliCommand.ts";
import * as DesktopApplicationMenu from "./window/DesktopApplicationMenu.ts";
import * as DesktopAssets from "./app/DesktopAssets.ts";
import * as DesktopClockFormat from "./app/DesktopClockFormat.ts";
import * as DesktopNetworkCost from "./app/DesktopNetworkCost.ts";
import * as DesktopPrimaryPaste from "./app/DesktopPrimaryPaste.ts";
import * as DesktopAlwaysOn from "./backend/DesktopAlwaysOn.ts";
import * as DesktopBackendConfiguration from "./backend/DesktopBackendConfiguration.ts";
import * as DesktopBackendPool from "./backend/DesktopBackendPool.ts";
import * as DesktopLocalEnvironmentAuth from "./backend/DesktopLocalEnvironmentAuth.ts";
import * as DesktopNetworkInterfaces from "./backend/DesktopNetworkInterfaces.ts";
import * as DesktopEnvironment from "./app/DesktopEnvironment.ts";
import * as DesktopManagedPolicy from "./app/DesktopManagedPolicy.ts";
import * as DesktopLifecycle from "./app/DesktopLifecycle.ts";
import * as DesktopLinuxUrlHandler from "./app/DesktopLinuxUrlHandler.ts";
import * as DesktopShutdown from "./app/DesktopShutdown.ts";
import * as DesktopObservability from "./app/DesktopObservability.ts";
import * as DesktopServerExposure from "./backend/DesktopServerExposure.ts";
import * as DesktopClientSettings from "./settings/DesktopClientSettings.ts";
import * as DesktopSavedEnvironments from "./settings/DesktopSavedEnvironments.ts";
import * as DesktopSnapShot from "./snapShot/DesktopSnapShot.ts";
import * as DesktopAppSettings from "./settings/DesktopAppSettings.ts";
import * as DesktopPreReadyFileSystem from "./app/DesktopPreReadyFileSystem.ts";
import * as DesktopPreReadyPlatform from "./app/DesktopPreReadyPlatform.ts";
import * as DesktopShellEnvironment from "./shell/DesktopShellEnvironment.ts";
import * as DesktopSshEnvironment from "./ssh/DesktopSshEnvironment.ts";
import * as DesktopSshPasswordPrompts from "./ssh/DesktopSshPasswordPrompts.ts";
import * as DesktopState from "./app/DesktopState.ts";
import * as DesktopLegacyLocalStorage from "./app/DesktopLegacyLocalStorage.ts";
import * as DesktopLowPowerMode from "./telemetry/DesktopLowPowerMode.ts";
import * as DesktopTelemetryPublisher from "./telemetry/DesktopTelemetryPublisher.ts";
import * as DesktopRendererHistory from "./telemetry/DesktopRendererHistory.ts";
import * as DesktopUpdatePolicy from "./updates/DesktopUpdatePolicy.ts";
import * as DesktopUpdates from "./updates/DesktopUpdates.ts";
import * as BrowserImport from "./preview/BrowserImport/BrowserImport.ts";
import * as LinuxBrowserSecret from "./preview/BrowserImport/LinuxBrowserSecret.ts";
import * as AppleSpeech from "./speech/AppleSpeech.ts";
import * as BrowserSession from "./preview/BrowserSession.ts";
import * as DesktopBrowserHost from "./preview/DesktopBrowserHost.ts";
import * as LoopbackTunnel from "./preview/LoopbackTunnel.ts";
import * as PreviewManager from "./preview/Manager.ts";
import * as PreviewPasskeys from "./preview/Passkeys.ts";
import * as DesktopWindow from "./window/DesktopWindow.ts";
import * as DesktopTray from "./window/DesktopTray.ts";
import * as DesktopWslBackend from "./wsl/DesktopWslBackend.ts";
import * as DesktopWslEnvironment from "./wsl/DesktopWslEnvironment.ts";
import * as DesktopWslServerTree from "./wsl/DesktopWslServerTree.ts";

const printVersion = process.argv.includes("--version");
if (printVersion) {
  try {
    NodeFS.writeSync(process.stdout.fd, `${Electron.app.getVersion()}\n`);
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "EPIPE") throw error;
  }
  Electron.app.exit(0);
}

const layerDesktopEnvironment = Layer.unwrap(
  Effect.gen(function* () {
    const metadata = yield* Effect.service(ElectronApp.ElectronApp).pipe(
      Effect.flatMap((app) => app.metadata),
    );
    const platform = yield* HostProcess.Platform;
    const processArch = yield* HostProcess.Architecture;
    return DesktopEnvironment.layer({
      dirname: __dirname,
      homeDirectory: NodeOS.homedir(),
      platform,
      processArch,
      ...metadata,
    });
  }),
);

const layerDesktopSshEnvironment = Layer.unwrap(
  Effect.gen(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const env = yield* HostProcess.Environment;
    return DesktopSshEnvironment.layer({
      // Per connect: the login shell's environment is installed after this layer is built.
      resolveCliRunner: Effect.sync(() =>
        DesktopSshEnvironment.resolveDesktopSshCliRunner(environment, env),
      ),
      resolveLauncherId: yield* Effect.cached(
        DesktopSshEnvironment.readOrCreateLauncherId(
          environment.path.join(environment.stateDir, "ssh-launcher-id"),
        ).pipe(
          Effect.provide(
            yield* Effect.context<FileSystem.FileSystem | SecureRandom.SecureRandom>(),
          ),
        ),
      ),
    });
  }),
);

const layerElectron = Layer.mergeAll(
  ElectronApp.layer,
  ElectronDialog.layer,
  ElectronMenu.layer,
  ElectronPowerMonitor.layer,
  ElectronProtocol.layer,
  ElectronSafeStorage.layer,
  ElectronShell.layer,
  ElectronTheme.layer,
  ElectronUpdater.layer,
  ElectronWindow.layer,
  DesktopIpc.layer(Electron.ipcMain).pipe(Layer.provide(ElectronWindow.layer)),
);

const layerDesktopFoundation = Layer.mergeAll(
  MacPermissions.layer,
  DesktopManagedPolicy.layer,
  DesktopState.layer,
  DesktopShutdown.layer,
  DesktopLegacyLocalStorage.layer,
  DesktopAppSettings.layer,
  DesktopClientSettings.layer,
  DesktopConnectionCatalogStore.layer.pipe(Layer.provideMerge(DesktopSavedEnvironments.layer)),
  DesktopConveneAccount.layer,
  DesktopAssets.layer,
  DesktopPrimaryPaste.layer,
  DesktopClockFormat.layer,
  DesktopObservability.layer,
  DesktopRendererHistory.layer,
  AppleSpeech.layer,
).pipe(Layer.provideMerge(layerDesktopEnvironment));

const layerDesktopSsh = layerDesktopSshEnvironment.pipe(
  Layer.provideMerge(DesktopSshPasswordPrompts.layer()),
);

const layerDesktopServerExposure = DesktopServerExposure.layer.pipe(
  Layer.provideMerge(DesktopNetworkInterfaces.layer),
  Layer.provideMerge(layerDesktopFoundation),
);

const layerDesktopPreview = PreviewManager.layer.pipe(
  Layer.provideMerge(LoopbackTunnel.layer),
  Layer.provideMerge(DesktopBrowserHost.layer),
  // IPC needs both services on the same BrowserSession.
  Layer.provideMerge(BrowserImport.layer.pipe(Layer.provide(LinuxBrowserSecret.layer))),
  Layer.provideMerge(BrowserSession.layer),
  Layer.provideMerge(PreviewPasskeys.layer),
  Layer.provideMerge(layerDesktopFoundation),
);

const layerDesktopWindow = DesktopWindow.layer.pipe(
  Layer.provideMerge(DesktopTray.layer.pipe(Layer.provideMerge(layerDesktopFoundation))),
  Layer.provideMerge(layerDesktopServerExposure),
  Layer.provideMerge(layerDesktopPreview),
);

const layerDesktopSnapShot = DesktopSnapShot.layer.pipe(
  Layer.provideMerge(layerDesktopWindow),
  Layer.provideMerge(layerDesktopFoundation),
);
const layerDesktopAppActivation = DesktopAppActivation.layer.pipe(
  Layer.provide(layerDesktopWindow),
);

const layerDesktopShellEnvironment = DesktopShellEnvironment.layer.pipe(
  Layer.provide(
    Layer.succeed(
      WindowsPathRegistry,
      makeWindowsPathReader(() => import("koffi")),
    ),
  ),
);

const layerDesktopWslEnvironment = DesktopWslEnvironment.layer.pipe(
  Layer.provide(
    Layer.succeed(
      DesktopWslEnvironment.WslServiceRegistry,
      DesktopWslEnvironment.makeWslServiceRegistryReader(() => import("koffi")),
    ),
  ),
);

const layerDesktopBackend = DesktopBackendPool.layer.pipe(
  Layer.provideMerge(DesktopAppIdentity.layer),
  Layer.provideMerge(DesktopBackendConfiguration.layer),
  Layer.provideMerge(layerDesktopWslEnvironment),
  Layer.provideMerge(DesktopWslServerTree.layer),
  Layer.provideMerge(
    DesktopTelemetryPublisher.layer.pipe(Layer.provide(DesktopLowPowerMode.layer)),
  ),
  Layer.provideMerge(layerDesktopShellEnvironment),
  Layer.provideMerge(layerDesktopWindow),
);

const layerDesktopWslBackend = DesktopWslBackend.layer.pipe(
  Layer.provideMerge(layerDesktopBackend),
);

const layerDesktopLocalEnvironmentAuth = DesktopLocalEnvironmentAuth.layer.pipe(
  Layer.provideMerge(layerDesktopBackend),
);

const layerDesktopApplication = Layer.mergeAll(
  DesktopLifecycle.layer,
  layerDesktopAppActivation,
  DesktopWebLinks.layer,
  DesktopApplicationMenu.layer,
  DesktopLinuxUrlHandler.layer,
  DesktopCliCommand.layer.pipe(
    Layer.provide(
      Layer.succeed(
        DesktopCliCommand.WindowsUserPathStore,
        DesktopCliCommand.makeWindowsUserPathStore(() => import("koffi")),
      ),
    ),
  ),
).pipe(
  Layer.provideMerge(DesktopCustomFrontend.layer),
  Layer.provideMerge(layerDesktopSnapShot),
  Layer.provideMerge(
    DesktopUpdates.layer.pipe(
      Layer.provide(DesktopUpdatePolicy.layer),
      Layer.provide(DesktopNetworkCost.layer),
      Layer.provide(DesktopAlwaysOn.layer),
      // The same layer as the foundation's, so the policy is still read once.
      Layer.provide(DesktopManagedPolicy.layer),
    ),
  ),
  // Updates closes the same tunnels the SSH IPC opens before quitAndInstall.
  Layer.provideMerge(layerDesktopSsh),
  Layer.provideMerge(layerDesktopWslBackend),
  Layer.provideMerge(layerDesktopLocalEnvironmentAuth),
);

// Clerk resolves userData before Electron is ready, so it gets the synchronous FileSystem.
const layerDesktopClerk = DesktopClerk.layer.pipe(
  Layer.provide(DesktopPreReadyFileSystem.layer),
  Layer.provideMerge(ElectronShell.layer),
  Layer.provideMerge(layerDesktopEnvironment),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  Layer.provideMerge(ElectronApp.layer),
);

const layerDesktopApplicationRuntime = layerDesktopApplication.pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  Layer.provideMerge(NodeHttpClient.layerUndici),
  Layer.provideMerge(NetService.layer),
  Layer.provideMerge(layerElectron),
);

// Pre-ready setup and Clerk must not yield before Clerk registers its scheme.
const layerDesktopRuntime = layerDesktopClerk.pipe(
  Layer.flatMap((clerkContext) =>
    layerDesktopApplicationRuntime.pipe(
      Layer.provideMerge(Layer.succeedContext(clerkContext)),
      Layer.provide(DesktopPreReadyPlatform.layerWaylandOutputWatch),
    ),
  ),
  Layer.provideMerge(DesktopPreReadyPlatform.layer),
);

let importedHome = false;
function prepareConveneUpgrade(): boolean {
  if (!Electron.app.isPackaged || process.env.T3CODE_HOME?.trim()) return true;
  try {
    const result = migrateConveneHome(NodeOS.homedir(), Electron.app.getPath("appData"));
    if (result.status === "nothing-to-migrate") return true;
    if (result.status === "previous-data-changed") {
      // Clerk must register its protocol synchronously. Decide before starting the backend.
      Electron.app.once("ready", () => {
        const zh = Electron.app.getLocale().startsWith("zh");
        const choice = Electron.dialog.showMessageBoxSync({
          type: "warning",
          title: "C3 Code",
          message: zh
            ? "旧版数据已恢复或更新，要继续使用 C3 Code 的现有数据吗？"
            : "Previous installation data changed. Continue with the existing C3 Code data?",
          detail: zh
            ? "两份数据都会保留，不会自动合并。要查看旧版新增的会话，请退出并打开旧版。"
            : "Both copies will be kept separately. To view sessions created in the previous app, quit and open that app.",
          buttons: zh ? ["继续使用 C3 Code", "退出"] : ["Continue with C3 Code", "Quit"],
          defaultId: 1,
          cancelId: 1,
        });
        if (choice !== 0) Electron.app.exit(0);
      });
      return true;
    }
    if (result.status === "migrated") {
      importedHome = true;
      const missing = result.missingFiles.length;
      const profiles = result.isolatedProviders.length;
      if (missing || profiles) {
        void Electron.app
          .whenReady()
          .then(() => {
            const zh = Electron.app.getLocale().startsWith("zh");
            return Electron.dialog.showMessageBox({
              type: "warning",
              title: zh ? "C3 Code 迁移" : "C3 Code migration",
              message: zh
                ? "部分数据无法读取，已保留原始目录。"
                : "Some files could not be imported. Your original data was preserved.",
              detail: [
                missing
                  ? zh
                    ? "有 " + missing + " 个文件未导入，部分附件或历史记录可能不完整。"
                    : "Missing files: " +
                      missing +
                      ". Some attachments or history may be incomplete."
                  : "",
                profiles
                  ? zh
                    ? "有 " + profiles + " 个提供方实例未导入，继续会话前请先恢复对应的原生数据。"
                    : "Skipped " +
                      profiles +
                      " provider profiles. Restore their original data before resuming affected sessions."
                  : "",
                (zh ? "迁移报告\n" : "Migration report\n") + result.marker,
              ]
                .filter(Boolean)
                .join("\n\n"),
            });
          })
          .catch((error: unknown) =>
            Effect.runSync(Effect.logWarning("Could not show the C3 migration warning", error)),
          );
      }
      return true;
    }
    Electron.dialog.showErrorBox(
      "Choose a C3 Code data directory",
      "C3 Code and the previous Convene installation have separate data or profiles. Set T3CODE_HOME to the data directory you want C3 Code to use and open it again. Both copies have been preserved.",
    );
  } catch (error) {
    Electron.dialog.showErrorBox(
      "C3 Code could not migrate the previous installation",
      error instanceof Error ? error.message : String(error),
    );
  }
  Electron.app.exit(1);
  return false;
}

if (!printVersion && prepareConveneUpgrade()) {
  const completeUpgrade =
    importedHome && HostProcess.Platform.defaultValue() === "linux"
      ? Effect.suspend(() => {
          try {
            archivePreviousConveneState(NodeOS.homedir());
            return Effect.void;
          } catch (error) {
            return Effect.logWarning("Could not archive the previous Convene state", error);
          }
        })
      : Effect.void;
  DesktopApp.program(completeUpgrade).pipe(
    Effect.provide(layerDesktopRuntime),
    NodeRuntime.runMain,
  );
}
