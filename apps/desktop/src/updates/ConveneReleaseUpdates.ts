import { conveneDownloadsPage } from "@t3tools/shared/cliRelease";
import type { ConveneDesktopUpdate, DesktopUpdateState } from "@t3tools/contracts/ipc";
import * as DateTime from "effect/DateTime";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopTelemetryPublisher from "../telemetry/DesktopTelemetryPublisher.ts";
import * as IpcChannels from "../ipc/channels.ts";
import type { DesktopUpdates } from "./DesktopUpdates.ts";
import { createInitialDesktopUpdateState } from "./updateMachine.ts";
import {
  removeAppImageStagingDir,
  replaceAppImageAtomically,
  stageAppImageUpdate,
  type AppImageUpdateTarget,
  type StagedAppImageUpdate,
} from "./appImageStaticDelta.ts";
import {
  ConveneRelease,
  conveneUrl,
  resolveConveneAppImageUpdateTarget,
  resolveConveneRelease,
} from "./conveneRelease.ts";

const CONNECT_FIRST = "Connect the desktop primary environment to Convene to check for updates.";
const MANUAL_INSTALL =
  "Download the package from your Convene platform and install it when you are ready.";
const CHECK_FAILED = "Could not check the Convene release. Please try again.";
const NO_PACKAGE =
  "This release has no matching package for this installation. Open your platform downloads for details.";
const CurrentBuild = Schema.Struct({ build_id: Schema.NonEmptyString });

function releaseMessage(release: ConveneDesktopUpdate) {
  const available = release.relation === "newer" || release.relation === "different-build";
  if (available && release.downloadUrl === null) return NO_PACKAGE;
  if (release.relation === "different-build")
    return "Your platform offers a different build of the same version.";
  if (release.relation === "older")
    return "Your platform offers an older version than this installation.";
  if (release.relation === "unknown-build")
    return "The local build identity is unavailable. Check your platform downloads.";
  return available ? MANUAL_INSTALL : null;
}

/** The platform release transport for the existing DesktopUpdates owner. */
export const make = Effect.gen(function* () {
  const config = yield* DesktopConfig.DesktopConfig;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const publisher = yield* DesktopTelemetryPublisher.DesktopTelemetryPublisher;
  const window = yield* ElectronWindow.ElectronWindow;
  const shell = yield* ElectronShell.ElectronShell;
  const fs = yield* FileSystem.FileSystem;
  const http = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);
  const buildId = yield* fs
    .readFileString(environment.path.join(environment.clientAssetsDir, "convene-build.json"))
    .pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(CurrentBuild))),
      Effect.map((info) => info.build_id),
      Effect.orElseSucceed(() => null),
    );
  const packageType = yield* fs
    .readFileString(environment.path.join(environment.resourcesPath, "package-type"))
    .pipe(
      Effect.map((value) => value.trim()),
      Effect.orElseSucceed(() => null),
    );
  const emptySource = (baseUrl: string | null): ConveneDesktopUpdate => {
    const helpUrl = conveneDownloadsPage(baseUrl);
    return {
      baseUrl,
      currentBuildId: buildId,
      releaseVersion: null,
      releaseBuildId: null,
      relation: null,
      downloadUrl: null,
      downloadsUrl: helpUrl,
      helpUrl,
    };
  };
  const initial = (): DesktopUpdateState => ({
    ...createInitialDesktopUpdateState(environment.appVersion, environment.runtimeInfo, "latest"),
    enabled: !config.disableAutoUpdate,
    status: config.disableAutoUpdate ? "disabled" : "idle",
    message: config.disableAutoUpdate
      ? "Automatic updates are disabled by the T3CODE_DISABLE_AUTO_UPDATE setting."
      : CONNECT_FIRST,
    convene: emptySource(null),
  });
  const state = yield* Ref.make(initial());
  const changes = yield* PubSub.sliding<DesktopUpdateState>(16);
  const mutex = yield* Semaphore.make(1);
  let baseUrl: string | null = null;
  let generation = 0;
  let downloadAttempt = 0;
  let checking: number | undefined;
  let downloading: number | undefined;
  let activeDownload: {
    readonly epoch: number;
    readonly cancel: Deferred.Deferred<void>;
  } | null = null;
  let installing = false;
  let configured = false;
  let appImageTarget: AppImageUpdateTarget | null = null;
  let stagedAppImage: {
    readonly epoch: number;
    readonly version: string;
    readonly buildId: string | null;
    readonly stagingDir: string;
    readonly staged: StagedAppImageUpdate;
  } | null = null;
  let appliedAppImage: {
    readonly epoch: number;
    readonly version: string;
    readonly buildId: string | null;
  } | null = null;
  const removeStagingDir = (dir: string | null) =>
    dir === null ? Effect.void : removeAppImageStagingDir(dir);
  const appliedMessage = (version: string) =>
    `Update ${version} has been applied to the AppImage. Quit and reopen C3 Code to finish updating.`;
  const setState = (next: DesktopUpdateState) =>
    mutex
      .withPermits(1)(Ref.set(state, next).pipe(Effect.andThen(PubSub.publish(changes, next))))
      .pipe(Effect.andThen(window.sendAll(IpcChannels.UPDATE_STATE_CHANNEL, next)));
  const getState = Ref.get(state);
  const checkedAt = DateTime.now.pipe(Effect.map(DateTime.formatIso));
  const check = Effect.fn("ConveneReleaseUpdates.check")(function* (_reason: string) {
    if (baseUrl === null || config.disableAutoUpdate || checking === generation) {
      return { checked: false, state: yield* getState };
    }
    const source = baseUrl;
    const epoch = generation;
    checking = epoch;
    const previous = yield* getState;
    yield* setState({ ...previous, status: "checking", message: null, errorContext: null });
    const result = yield* http.get(conveneUrl(source, "downloads/release.json")).pipe(
      Effect.mapError(() => "request" as const),
      Effect.flatMap((response) =>
        HttpClientResponse.schemaBodyJson(ConveneRelease)(response).pipe(
          Effect.mapError(() => "manifest" as const),
        ),
      ),
      Effect.flatMap((manifest) =>
        Effect.try({
          try: () => {
            const appImage = Option.isSome(config.appImagePath);
            const release = resolveConveneRelease(manifest, {
              version: environment.appVersion,
              buildId,
              baseUrl: source,
              platform: environment.platform,
              runtimeInfo: environment.runtimeInfo,
              packageType,
              appImage,
            });
            const deltaTarget = resolveConveneAppImageUpdateTarget(manifest, {
              baseUrl: source,
              platform: environment.platform,
              runtimeInfo: environment.runtimeInfo,
              packageType,
              appImage,
            });
            const notes =
              typeof manifest.release_notes === "string" ? manifest.release_notes.trim() : "";
            return {
              release,
              deltaTarget,
              releaseNotes: notes
                ? [{ version: manifest.version, intro: notes, items: [], totalItems: 0 }]
                : [],
            };
          },
          catch: () => "version" as const,
        }),
      ),
      Effect.timeoutOrElse({
        duration: "15 seconds",
        orElse: () => Effect.fail("timeout" as const),
      }),
      Effect.exit,
    );
    if (checking === epoch) checking = undefined;
    if (epoch !== generation) return { checked: false, state: yield* getState };
    const timestamp = yield* checkedAt;
    if (result._tag === "Failure") {
      const reason = Cause.squash(result.cause);
      yield* Effect.logWarning("Convene release check failed", {
        stage: typeof reason === "string" ? reason : "unexpected",
      });
      yield* setState({
        ...previous,
        status: "error",
        message: CHECK_FAILED,
        errorContext: "check",
        canRetry: true,
        checkedAt: timestamp,
      });
    } else {
      const { release, deltaTarget, releaseNotes } = result.value;
      const available = release.relation === "newer" || release.relation === "different-build";
      const alreadyApplied =
        available &&
        appliedAppImage !== null &&
        appliedAppImage.epoch === epoch &&
        appliedAppImage.version === release.releaseVersion &&
        appliedAppImage.buildId === release.releaseBuildId;
      if (!alreadyApplied) {
        appliedAppImage = null;
      }
      appImageTarget = available && !alreadyApplied ? deltaTarget : null;
      const conveneRelease: ConveneDesktopUpdate =
        Option.isSome(config.appImagePath) && deltaTarget !== null
          ? { ...release, appImageDeltaPilot: true }
          : release;
      const keepsStaged =
        available &&
        !alreadyApplied &&
        stagedAppImage !== null &&
        stagedAppImage.epoch === epoch &&
        stagedAppImage.version === release.releaseVersion &&
        stagedAppImage.buildId === release.releaseBuildId;
      if (!keepsStaged && stagedAppImage !== null) {
        const staleDir = stagedAppImage.stagingDir;
        stagedAppImage = null;
        yield* removeStagingDir(staleDir);
      }
      yield* setState({
        ...previous,
        status: alreadyApplied
          ? "up-to-date"
          : keepsStaged
            ? "downloaded"
            : available
              ? "available"
              : release.relation === "unknown-build"
                ? "idle"
                : "up-to-date",
        availableVersion: available && !alreadyApplied ? release.releaseVersion : null,
        downloadedVersion: keepsStaged ? stagedAppImage!.version : null,
        downloadPercent: keepsStaged ? 100 : null,
        releaseNotes,
        checkedAt: timestamp,
        message: alreadyApplied
          ? appliedMessage(appliedAppImage!.version)
          : keepsStaged
            ? previous.message
            : releaseMessage(release),
        errorContext: null,
        canRetry: false,
        convene: conveneRelease,
      });
    }
    return { checked: true, state: yield* getState };
  });
  const rejectInstall = getState.pipe(
    Effect.map((current) => ({
      accepted: false,
      completed: false,
      state: { ...current, message: MANUAL_INSTALL },
    })),
  );
  return {
    getState,
    isActionActive: Effect.sync(
      () => checking !== undefined || downloading !== undefined || installing,
    ),
    isInstallActive: Effect.sync(() => installing),
    subscribe: mutex.withPermits(1)(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes);
        return { latest: yield* getState, changes: Stream.fromSubscription(subscription) };
      }),
    ),
    emitState: getState.pipe(
      Effect.flatMap((current) => window.sendAll(IpcChannels.UPDATE_STATE_CHANNEL, current)),
    ),
    disabledReason: getState.pipe(
      Effect.map((current) =>
        current.enabled ? Option.none<string>() : Option.fromNullishOr(current.message),
      ),
    ),
    configure: Effect.gen(function* () {
      if (configured) return;
      configured = true;
      const scope = yield* Scope.Scope;
      yield* publisher.conveneUpdateSources.pipe(
        Stream.changes,
        Stream.runForEach((next) =>
          Effect.gen(function* () {
            if (next === baseUrl) return;
            const previousDownload = activeDownload;
            const previousStagedDir = stagedAppImage?.stagingDir ?? null;
            generation += 1;
            baseUrl = next;
            checking = undefined;
            downloading = undefined;
            activeDownload = null;
            appImageTarget = null;
            stagedAppImage = null;
            appliedAppImage = null;
            if (previousDownload !== null) {
              yield* Deferred.succeed(previousDownload.cancel, undefined).pipe(Effect.ignore);
            }
            yield* removeStagingDir(previousStagedDir);
            yield* setState({
              ...initial(),
              convene: emptySource(next),
              message: config.disableAutoUpdate ? initial().message : next ? null : CONNECT_FIRST,
            });
            if (next !== null) yield* check("connection").pipe(Effect.forkIn(scope));
          }),
        ),
        Effect.forkIn(scope),
      );
      yield* Effect.sleep("4 minutes").pipe(
        Effect.andThen(check("poll")),
        Effect.forever,
        Effect.forkIn(scope),
      );
    }),
    // The connected platform owns the release channel.
    setChannel: () => getState,
    check,
    download: Effect.gen(function* () {
      const current = yield* getState;
      const release = current.convene;
      const url = release?.downloadUrl ?? release?.downloadsUrl;
      if (
        !release ||
        current.availableVersion === null ||
        (current.status !== "available" && current.status !== "error") ||
        !url ||
        release.baseUrl !== baseUrl ||
        downloading !== undefined
      ) {
        return { accepted: false, completed: false, state: current };
      }
      const epoch = generation;
      if (Option.isSome(config.appImagePath) && appImageTarget !== null) {
        const target = appImageTarget;
        const baselinePath = config.appImagePath.value;
        downloadAttempt += 1;
        const stagingDir = environment.path.join(
          environment.baseDir,
          "runtime",
          "appimage-delta-pilot",
          `gen-${epoch}-${downloadAttempt}`,
        );
        const cancel = yield* Deferred.make<void>();
        downloading = epoch;
        activeDownload = { epoch, cancel };
        yield* setState({
          ...current,
          status: "downloading",
          downloadPercent: 0,
          message: null,
          errorContext: null,
          canRetry: false,
        });
        const raceOutcome = yield* Effect.raceFirst(
          stageAppImageUpdate({
            http,
            baselinePath,
            stagingDir,
            target,
          }).pipe(
            Effect.onInterrupt(() => removeStagingDir(stagingDir)),
            Effect.result,
            Effect.map((result) => ({ _tag: "settled" as const, result })),
          ),
          Deferred.await(cancel).pipe(Effect.as({ _tag: "cancelled" as const })),
        ).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (downloading === epoch) downloading = undefined;
              if (activeDownload?.cancel === cancel) activeDownload = null;
            }),
          ),
        );
        if (raceOutcome._tag === "cancelled" || epoch !== generation) {
          yield* removeStagingDir(stagingDir);
          return { accepted: false, completed: false, state: yield* getState };
        }
        const stagedResult = raceOutcome.result;
        if (stagedResult._tag === "Failure") {
          yield* removeStagingDir(stagingDir);
          yield* Effect.logWarning("Convene AppImage static delta staging failed", {
            stage: stagedResult.failure.stage,
            detail: stagedResult.failure.detail,
          });
          yield* setState({
            ...current,
            status: "error",
            downloadPercent: null,
            errorContext: "download",
            canRetry: true,
            message: "Could not download and verify the AppImage update. Please try again.",
          });
          return { accepted: true, completed: false, state: yield* getState };
        }
        const previousStagedDir = stagedAppImage?.stagingDir ?? null;
        stagedAppImage = {
          epoch,
          version: current.availableVersion,
          buildId: release.releaseBuildId,
          stagingDir,
          staged: stagedResult.success,
        };
        if (previousStagedDir !== null && previousStagedDir !== stagingDir) {
          yield* removeStagingDir(previousStagedDir);
        }
        yield* setState({
          ...current,
          status: "downloaded",
          downloadedVersion: current.availableVersion,
          downloadPercent: 100,
          errorContext: null,
          canRetry: false,
          message:
            stagedResult.success.route === "delta"
              ? "AppImage update reconstructed from static delta and verified."
              : "AppImage update downloaded in full and verified.",
        });
        return { accepted: true, completed: true, state: yield* getState };
      }
      const opened = yield* shell.openExternal(url);
      if (epoch !== generation)
        return { accepted: false, completed: false, state: yield* getState };
      if (!opened)
        yield* setState({
          ...current,
          status: "error",
          errorContext: "download",
          canRetry: true,
          message: "Could not open the platform download. Please try again.",
        });
      else if (current.errorContext === "download")
        yield* setState({
          ...current,
          status: "available",
          errorContext: null,
          canRetry: false,
          message: releaseMessage(release),
        });
      return { accepted: true, completed: opened, state: yield* getState };
    }),
    install: rejectInstall,
    installConfirmed: Effect.fn("ConveneReleaseUpdates.installConfirmed")(function* (
      expectedVersion: string,
    ) {
      const current = yield* getState;
      const prepared = stagedAppImage;
      if (
        !expectedVersion.trim() ||
        !prepared ||
        prepared.epoch !== generation ||
        current.status !== "downloaded" ||
        current.downloadedVersion !== expectedVersion ||
        prepared.version !== expectedVersion ||
        Option.isNone(config.appImagePath) ||
        installing
      ) {
        return { accepted: false, completed: false, state: current };
      }
      installing = true;
      const replaced = yield* replaceAppImageAtomically({
        candidatePath: prepared.staged.candidatePath,
        targetAppImagePath: config.appImagePath.value,
        expectedSize: prepared.staged.size,
        expectedSha256: prepared.staged.sha256,
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            installing = false;
          }),
        ),
        Effect.result,
      );
      if (replaced._tag === "Failure") {
        stagedAppImage = null;
        yield* removeStagingDir(prepared.stagingDir);
        yield* setState({
          ...current,
          status: "error",
          downloadedVersion: null,
          downloadPercent: null,
          errorContext: "install",
          canRetry: true,
          message: replaced.failure.message,
        });
        return { accepted: true, completed: false, state: yield* getState };
      }
      stagedAppImage = null;
      yield* removeStagingDir(prepared.stagingDir);
      appliedAppImage = {
        epoch: prepared.epoch,
        version: prepared.version,
        buildId: prepared.buildId,
      };
      appImageTarget = null;
      yield* setState({
        ...current,
        status: "up-to-date",
        availableVersion: null,
        downloadedVersion: null,
        downloadPercent: null,
        errorContext: null,
        canRetry: false,
        message: appliedMessage(prepared.version),
      });
      return { accepted: true, completed: true, state: yield* getState };
    }),
    // Remote commits and startup recovery stay rejected for Convene releases.
    installPrepared: (_expectedVersion: string) =>
      rejectInstall.pipe(Effect.map((result) => ({ ...result, failed: true }))),
  } satisfies DesktopUpdates["Service"];
});
