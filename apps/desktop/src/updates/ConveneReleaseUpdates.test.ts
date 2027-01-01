// oxlint-disable effecttsgo/node-builtin-import -- AppImage static delta integration test writes temporary fixtures and invokes zstd.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopTelemetryPublisher from "../telemetry/DesktopTelemetryPublisher.ts";
import * as ConveneReleaseUpdates from "./ConveneReleaseUpdates.ts";
import * as DesktopUpdates from "./DesktopUpdates.ts";
import * as DesktopRemoteUpdates from "./DesktopRemoteUpdates.ts";
import { installUpdate } from "../ipc/methods/updates.ts";
import { sha256File } from "./appImageStaticDelta.ts";
import type { ConveneRelease } from "./conveneRelease.ts";
import { DesktopUpdateActionResultSchema } from "@t3tools/contracts/ipc";
import type {
  DesktopTelemetryRequestDesktopUpdate,
  DesktopUpdateStatusReport,
} from "@t3tools/contracts/resourceTelemetry";

const release = (version: string, build_id = version) => ({
  version,
  build_id,
  packages: [
    { platform: "linux-x64", version_key: `versions/${version}/${build_id}/linux-x64/client.deb` },
  ],
});

const harness = (
  options: {
    release?: typeof ConveneRelease.Type;
    buildId?: string | null;
    open?: boolean;
    blockOpen?: boolean;
    http?: ReturnType<typeof HttpClient.make>;
    t3Home?: string;
    appImagePath?: string;
  } = {},
) =>
  Effect.gen(function* () {
    const source = yield* SubscriptionRef.make<string | null>(null);
    const requested = yield* Deferred.make<void>();
    const releaseA = yield* Deferred.make<void>();
    const blockOld = yield* Ref.make(false);
    const opened: string[] = [];
    const openResult = yield* Ref.make(options.open ?? true);
    const openStarted = yield* Deferred.make<void>();
    const releaseOpen = yield* Deferred.make<boolean>();
    const requests: string[] = [];
    const remoteRequests = yield* Queue.unbounded<DesktopTelemetryRequestDesktopUpdate>();
    const reported = yield* Deferred.make<DesktopUpdateStatusReport>();
    const publisher = DesktopTelemetryPublisher.DesktopTelemetryPublisher.of({
      conveneUpdateSources: SubscriptionRef.changes(source),
      latest: Effect.succeedNone,
      changes: Stream.empty,
      encoded: Stream.empty,
      handleControlForSource: () => Effect.void,
      removeControlSource: () => Effect.void,
      publishUpdateReport: (report) =>
        report.outcome ? Deferred.succeed(reported, report).pipe(Effect.asVoid) : Effect.void,
      updateRequests: Stream.fromQueue(remoteRequests),
      updateCommits: Stream.empty,
      updateCancellations: Stream.empty,
    });
    const http =
      options.http ??
      HttpClient.make((request) =>
        Effect.gen(function* () {
          requests.push(request.url);
          if (request.url.includes("/a/") && (yield* Ref.get(blockOld))) {
            yield* Deferred.succeed(requested, undefined);
            yield* Deferred.await(releaseA);
          }
          return HttpClientResponse.fromWeb(
            request,
            request.url.includes("/broken/")
              ? new Response(null, { status: 503 })
              : Response.json(
                  options.release ??
                    (request.url.includes("/a/")
                      ? {
                          ...release("0.1.0-convene.10", "platform-a"),
                          release_notes: "Platform A notes",
                        }
                      : release("0.1.0-convene.10")),
                ),
          );
        }),
      );
    const config = DesktopConfig.layerTest({
      T3CODE_HOME: options.t3Home ?? "/tmp/t3-issue31-unit",
      ...(options.appImagePath ? { APPIMAGE: options.appImagePath } : {}),
    });
    const environment = DesktopEnvironment.layer({
      dirname: "/repo/apps/desktop/src",
      homeDirectory: "/tmp/t3-issue31-unit-home",
      platform: "linux",
      processArch: "x64",
      appVersion: "0.1.0-convene.2",
      appPath: "/repo",
      isPackaged: true,
      resourcesPath: "/resources",
      runningUnderArm64Translation: false,
    }).pipe(Layer.provide(Layer.merge(config, NodeServices.layer)));
    const deps = Layer.mergeAll(
      Layer.succeed(HttpClient.HttpClient, http),
      config,
      environment,
      Layer.succeed(DesktopTelemetryPublisher.DesktopTelemetryPublisher, publisher),
      Layer.mock(ElectronWindow.ElectronWindow)({ sendAll: () => Effect.void }),
      Layer.mock(ElectronShell.ElectronShell)({
        openExternal: (url) =>
          Effect.gen(function* () {
            opened.push(String(url));
            yield* Deferred.succeed(openStarted, undefined);
            return yield* options.blockOpen ? Deferred.await(releaseOpen) : Ref.get(openResult);
          }),
      }),
      FileSystem.layerNoop({
        readFileString: (path) =>
          Effect.succeed(
            path.endsWith("package-type")
              ? "deb"
              : JSON.stringify({
                  build_id: options.buildId === undefined ? "local" : options.buildId,
                }),
          ),
      }),
    );
    const updates = yield* ConveneReleaseUpdates.make.pipe(Effect.provide(deps));
    return {
      updates,
      source,
      requested,
      releaseA,
      blockOld,
      opened,
      openResult,
      openStarted,
      releaseOpen,
      requests,
      publisher,
      remoteRequests,
      reported,
    };
  });

it.effect(
  "drops a late old-platform result, downloads the exact new-platform build and clears on unpair",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness();
        yield* h.updates.configure;
        assert.isFalse((yield* h.updates.check("manual")).checked);
        const { changes } = yield* h.updates.subscribe;
        const initial = yield* changes.pipe(
          Stream.filter((s) => s.status === "available"),
          Stream.runHead,
          Effect.forkChild,
        );
        yield* SubscriptionRef.set(h.source, "https://platform.example/a");
        assert.equal(
          Option.getOrThrow(yield* Fiber.join(initial)).releaseNotes[0]?.intro,
          "Platform A notes",
        );
        yield* Ref.set(h.blockOld, true);
        const oldCheck = yield* h.updates.check("manual").pipe(Effect.forkChild);
        yield* Deferred.await(h.requested);
        const ready = yield* changes.pipe(
          Stream.filter(
            (s) => s.status === "available" && s.convene?.baseUrl?.endsWith("/b") === true,
          ),
          Stream.runHead,
          Effect.forkChild,
        );
        yield* SubscriptionRef.set(h.source, "https://platform.example/b");
        const current = Option.getOrThrow(yield* Fiber.join(ready));
        assert.equal(current.availableVersion, "0.1.0-convene.10");
        assert.deepEqual(current.releaseNotes, []);
        yield* Deferred.succeed(h.releaseA, undefined);
        assert.isFalse((yield* Fiber.join(oldCheck)).checked);
        const afterLateCheck = yield* h.updates.getState;
        assert.equal(afterLateCheck.convene?.releaseBuildId, "0.1.0-convene.10");
        assert.deepEqual(afterLateCheck.releaseNotes, []);
        assert.isTrue((yield* h.updates.download).completed);
        assert.deepEqual(h.opened, [
          "https://platform.example/b/downloads/file/versions/0.1.0-convene.10/0.1.0-convene.10/linux-x64/client.deb",
        ]);
        assert.isFalse((yield* h.updates.install).accepted);
        const cleared = yield* changes.pipe(
          Stream.filter((s) => s.convene?.baseUrl === null),
          Stream.runHead,
          Effect.forkChild,
        );
        yield* SubscriptionRef.set(h.source, null);
        assert.isNull(Option.getOrThrow(yield* Fiber.join(cleared)).availableVersion);
        assert.isFalse((yield* h.updates.download).accepted);
      }),
    ),
);

it.effect(
  "checks after binding and on the poll interval, reports real HTTP failure and can recover manually",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness();
        yield* h.updates.configure;
        const { changes } = yield* h.updates.subscribe;
        const failed = yield* changes.pipe(
          Stream.filter((s) => s.status === "error"),
          Stream.runHead,
          Effect.forkChild,
        );
        yield* SubscriptionRef.set(h.source, "https://platform.example/broken");
        const failedState = Option.getOrThrow(yield* Fiber.join(failed));
        assert.equal(failedState.errorContext, "check");
        assert.equal(
          failedState.convene?.downloadsUrl,
          "https://platform.example/broken/help/t3code",
        );
        assert.isTrue((yield* h.updates.check("manual")).checked);
        assert.equal((yield* h.updates.getState).status, "error");
        const checked = yield* changes.pipe(
          Stream.filter((s) => s.status === "available"),
          Stream.runHead,
          Effect.forkChild,
        );
        yield* SubscriptionRef.set(h.source, "https://platform.example/b");
        yield* Fiber.join(checked);
        const before = h.requests.length;
        yield* TestClock.adjust("4 minutes");
        assert.isAbove(h.requests.length, before);
      }),
    ),
);

it.effect("keeps the available release usable across a same-platform check failure", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const response = yield* Ref.make<"available" | "unavailable" | "stalled">("available");
      const h = yield* harness({
        http: HttpClient.make((request) =>
          Ref.get(response).pipe(
            Effect.flatMap((status) =>
              status === "stalled"
                ? Effect.never
                : Effect.succeed(
                    HttpClientResponse.fromWeb(
                      request,
                      status === "unavailable"
                        ? new Response(null, { status: 503 })
                        : Response.json(release("0.1.0-convene.10")),
                    ),
                  ),
            ),
          ),
        ),
      });
      yield* h.updates.configure;
      const { changes } = yield* h.updates.subscribe;
      const ready = yield* changes.pipe(
        Stream.filter((state) => state.status === "available"),
        Stream.runHead,
        Effect.forkChild,
      );
      yield* SubscriptionRef.set(h.source, "https://platform.example/b");
      const available = Option.getOrThrow(yield* Fiber.join(ready));

      yield* Ref.set(response, "unavailable");
      const result = yield* h.updates.check("manual");
      assert.isTrue(result.checked);
      assert.equal(result.state.errorContext, "check");
      assert.equal(result.state.availableVersion, available.availableVersion);
      assert.deepEqual(result.state.convene, available.convene);
      assert.isTrue((yield* h.updates.download).completed);
      assert.deepEqual(h.opened, [available.convene!.downloadUrl]);

      yield* Ref.set(response, "stalled");
      const pending = yield* h.updates.check("manual").pipe(Effect.forkChild);
      yield* TestClock.adjust("15 seconds");
      const timedOut = yield* Fiber.join(pending);
      assert.isTrue(timedOut.checked);
      assert.equal(timedOut.state.errorContext, "check");
      assert.equal(timedOut.state.availableVersion, available.availableVersion);

      yield* Ref.set(response, "available");
      const recovered = yield* h.updates.check("manual");
      assert.equal(recovered.state.status, "available");
      assert.deepEqual(recovered.state.convene, available.convene);
    }),
  ),
);

it.effect("replaces notes with the checked build and clears them for legacy or invalid notes", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const version = "0.1.0-convene.10";
      const original = {
        ...release(version, "first"),
        release_notes: "First build notes",
      };
      const revision = {
        ...release(version, "revision"),
        release_notes: "Revision notes",
      };
      const rollback = {
        ...release("0.1.0-convene.1", "rollback"),
        release_notes: "Rollback notes",
      };
      const response = yield* Ref.make<typeof ConveneRelease.Type>(original);
      const h = yield* harness({
        http: HttpClient.make((request) =>
          Ref.get(response).pipe(
            Effect.map((manifest) => HttpClientResponse.fromWeb(request, Response.json(manifest))),
          ),
        ),
      });
      yield* h.updates.configure;
      const { changes } = yield* h.updates.subscribe;
      const ready = yield* changes.pipe(
        Stream.filter((state) => state.status === "available"),
        Stream.runHead,
        Effect.forkChild,
      );
      yield* SubscriptionRef.set(h.source, "https://platform.example/b");
      assert.equal(
        Option.getOrThrow(yield* Fiber.join(ready)).releaseNotes[0]?.intro,
        original.release_notes,
      );

      for (const withoutNotes of [
        release(version, "legacy"),
        { ...release(version, "blank"), release_notes: " \n\t " },
        { ...release(version, "invalid"), release_notes: ["not a string"] },
      ]) {
        yield* Ref.set(response, revision);
        const replaced = (yield* h.updates.check("manual")).state;
        assert.equal(replaced.convene?.releaseBuildId, revision.build_id);
        assert.equal(replaced.releaseNotes[0]?.intro, revision.release_notes);

        yield* Ref.set(response, withoutNotes);
        const cleared = (yield* h.updates.check("manual")).state;
        assert.equal(cleared.status, "available");
        assert.equal(cleared.convene?.releaseBuildId, withoutNotes.build_id);
        assert.deepEqual(cleared.releaseNotes, []);
      }

      yield* Ref.set(response, revision);
      yield* h.updates.check("manual");
      yield* Ref.set(response, rollback);
      const rolledBack = (yield* h.updates.check("manual")).state;
      assert.equal(rolledBack.convene?.relation, "older");
      assert.deepEqual(rolledBack.releaseNotes, [
        { version: rollback.version, intro: rollback.release_notes, items: [], totalItems: 0 },
      ]);
    }),
  ),
);

it.effect.each([
  ["same build", release("0.1.0-convene.2", "local"), "up-to-date", "same", "local"],
  [
    "same version revision",
    release("0.1.0-convene.2", "revision"),
    "available",
    "different-build",
    "local",
  ],
  ["older release", release("0.1.0-convene.1"), "up-to-date", "older", "local"],
  ["unknown local build", release("0.1.0-convene.2"), "idle", "unknown-build", null],
  [
    "no matching package",
    { ...release("0.1.0-convene.10"), packages: [] },
    "available",
    "newer",
    "local",
  ],
] as const)(
  "reports %s consistently for automatic and manual checks",
  ([_name, published, expectedStatus, expectedRelation, buildId]) =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness({ release: published, buildId });
        yield* h.updates.configure;
        const { changes } = yield* h.updates.subscribe;
        const checked = yield* changes.pipe(
          Stream.filter((s) => s.checkedAt !== null && s.status !== "checking"),
          Stream.runHead,
          Effect.forkChild,
        );
        yield* SubscriptionRef.set(h.source, "https://platform.example/b");
        const automatic = Option.getOrThrow(yield* Fiber.join(checked));
        const manual = (yield* h.updates.check("manual")).state;
        for (const state of [automatic, manual]) {
          assert.equal(state.status, expectedStatus);
          assert.equal(state.convene?.relation, expectedRelation);
          if (published.packages.length === 0) {
            assert.isNull(state.convene?.downloadUrl);
            assert.include(state.message, "no matching package");
          }
        }
        if (published.packages.length === 0) {
          assert.isTrue((yield* h.updates.download).completed);
          assert.deepEqual(h.opened, ["https://platform.example/b/help/t3code"]);
        }
      }),
    ),
);

it.effect.each([
  {
    name: "newer release",
    published: release("0.1.0-convene.10"),
    message: "install it when you are ready",
  },
  {
    name: "same-version revision",
    published: release("0.1.0-convene.2", "revision"),
    message: "different build",
  },
  {
    name: "no matching package",
    published: { ...release("0.1.0-convene.10"), packages: [] },
    message: "no matching package",
  },
])(
  "clears an external-open error after retry for $name without entering install state",
  ({ published, message }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness({ open: false, release: published });
        yield* h.updates.configure;
        const { changes } = yield* h.updates.subscribe;
        const checked = yield* changes.pipe(
          Stream.filter((s) => s.status === "available"),
          Stream.runHead,
          Effect.forkChild,
        );
        yield* SubscriptionRef.set(h.source, "https://platform.example/b");
        yield* Fiber.join(checked);
        const action = yield* h.updates.download;
        assert.isFalse(action.completed);
        assert.equal(action.state.errorContext, "download");
        assert.isNull(action.state.downloadedVersion);
        assert.isFalse((yield* h.updates.install).accepted);
        yield* Ref.set(h.openResult, true);
        const retry = yield* h.updates.download;
        assert.isTrue(retry.completed);
        assert.equal(retry.state.status, "available");
        assert.isNull(retry.state.errorContext);
        assert.isFalse(retry.state.canRetry);
        assert.include(retry.state.message, message);
        assert.isNull(retry.state.downloadedVersion);
      }),
    ),
);

it.effect(
  "rejects remote automatic installation without opening a download or preparing an install",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness();
        yield* h.updates.configure;
        const { changes } = yield* h.updates.subscribe;
        const checked = yield* changes.pipe(
          Stream.filter((s) => s.status === "available"),
          Stream.runHead,
          Effect.forkChild,
        );
        yield* SubscriptionRef.set(h.source, "https://platform.example/b");
        yield* Fiber.join(checked);
        yield* DesktopRemoteUpdates.listen.pipe(
          Effect.provideService(DesktopUpdates.DesktopUpdates, h.updates),
          Effect.provideService(DesktopTelemetryPublisher.DesktopTelemetryPublisher, h.publisher),
          Effect.provide(Layer.mock(DesktopBackendPool.DesktopBackendPool)({})),
        );
        yield* Queue.offer(h.remoteRequests, {
          version: 1,
          type: "requestDesktopUpdate",
          requestId: "manual-only",
        });
        const report = yield* Deferred.await(h.reported);
        assert.equal(report.outcome, "failed");
        assert.include(report.reason, "install it when you are ready");
        assert.deepEqual(h.opened, []);
        assert.isNull(report.state.downloadedVersion);
        assert.isFalse(yield* h.updates.isInstallActive);
      }),
    ),
);

it.live(
  "reads an isolated real HTTP release and opens its immutable build URL without preparing an install",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const notes = "修正连接状态\n\n详情显示 <pending> 和 **literal**。";
        const manifest = {
          ...release("0.1.0-convene.10", "http-build"),
          release_notes: `\n${notes}\n`,
        };
        const route = HttpRouter.add(
          "GET",
          "/tenant/downloads/release.json",
          HttpServerResponse.json(manifest),
        );
        const serverContext = yield* Layer.build(
          HttpRouter.serve(route, { disableListenLog: true }).pipe(
            Layer.provideMerge(NodeHttpServer.layerTest),
          ),
        );
        const server = Context.get(serverContext, HttpServer.HttpServer);
        const clientContext = yield* Layer.build(FetchHttpClient.layer);
        const h = yield* harness({ http: Context.get(clientContext, HttpClient.HttpClient) });
        yield* h.updates.configure;
        const { changes } = yield* h.updates.subscribe;
        const ready = yield* changes.pipe(
          Stream.filter((state) => state.status === "available"),
          Stream.runHead,
          Effect.forkChild,
        );
        const baseUrl = `${HttpServer.formatAddress(server.address)}/tenant`;
        yield* SubscriptionRef.set(h.source, baseUrl);
        const automatic = Option.getOrThrow(yield* Fiber.join(ready));
        assert.equal(automatic.convene?.releaseBuildId, "http-build");
        assert.isUndefined(automatic.convene?.appImageDeltaPilot);
        assert.deepEqual(automatic.releaseNotes, [
          { version: manifest.version, intro: notes, items: [], totalItems: 0 },
        ]);
        const manual = yield* h.updates.check("web-ui");
        assert.isTrue(manual.checked);
        assert.deepEqual(manual.state.releaseNotes, automatic.releaseNotes);
        assert.isTrue((yield* h.updates.download).completed);
        assert.deepEqual(h.opened, [
          `${baseUrl}/downloads/file/versions/0.1.0-convene.10/http-build/linux-x64/client.deb`,
        ]);
        assert.isFalse((yield* h.updates.install).accepted);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("does not restore the old platform when its OS open fails after switching sources", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const h = yield* harness({ blockOpen: true });
      yield* h.updates.configure;
      const { changes } = yield* h.updates.subscribe;
      const first = yield* changes.pipe(
        Stream.filter((s) => s.status === "available"),
        Stream.runHead,
        Effect.forkChild,
      );
      yield* SubscriptionRef.set(h.source, "https://platform.example/a");
      yield* Fiber.join(first);
      const opening = yield* h.updates.download.pipe(Effect.forkChild);
      yield* Deferred.await(h.openStarted);
      const second = yield* changes.pipe(
        Stream.filter(
          (s) => s.status === "available" && s.convene?.baseUrl?.endsWith("/b") === true,
        ),
        Stream.runHead,
        Effect.forkChild,
      );
      yield* SubscriptionRef.set(h.source, "https://platform.example/b");
      yield* Fiber.join(second);
      yield* Deferred.succeed(h.releaseOpen, false);
      const result = yield* Fiber.join(opening);
      assert.isFalse(result.accepted);
      assert.isFalse(result.completed);
      assert.equal(result.state.convene?.baseUrl, "https://platform.example/b");
      assert.equal(result.state.availableVersion, "0.1.0-convene.10");
      assert.equal(result.state.status, "available");
      assert.isNull(result.state.errorContext);
    }),
  ),
);

it.live(
  "requires version-bound explicit confirmation for AppImage delta install, keeps remote/unversioned paths rejected, and recovers safely on failure",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dir = yield* Effect.acquireRelease(
          Effect.promise(() =>
            NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "c3-convene-appimage-")),
          ),
          (path) => Effect.promise(() => NodeFSP.rm(path, { recursive: true, force: true })),
        );
        const baselineBuf = Buffer.alloc(128 * 1024);
        for (let i = 0; i < baselineBuf.length; i += 64) {
          NodeCrypto.createHash("sha512").update(`c3:${i}`).digest().copy(baselineBuf, i, 0, 64);
        }
        const targetBuf = Buffer.from(baselineBuf);
        Buffer.from("C3-0.1.0-convene.10-appimage".repeat(16)).copy(targetBuf, 4096);

        const appImagePath = NodePath.join(dir, "C3-Code.AppImage");
        const targetPath = NodePath.join(dir, "target.AppImage");
        const patchPath = NodePath.join(dir, "delta.zst");
        const t3Home = NodePath.join(dir, "t3home");
        yield* Effect.promise(async () => {
          await NodeFSP.writeFile(appImagePath, baselineBuf);
          await NodeFSP.writeFile(targetPath, targetBuf);
          const encoded = NodeChildProcess.spawnSync(
            "zstd",
            ["-q", "-3", "-T1", `--patch-from=${appImagePath}`, targetPath, "-o", patchPath],
            { encoding: "utf8" },
          );
          if (encoded.status !== 0) throw new Error(encoded.stderr);
        });
        const patchBuf = yield* Effect.promise(() => NodeFSP.readFile(patchPath));
        const baselineSha = yield* Effect.promise(() => sha256File(appImagePath));
        const targetSha = yield* Effect.promise(() => sha256File(targetPath));
        const patchSha = yield* Effect.promise(() => sha256File(patchPath));

        const versionKey = "versions/0.1.0-convene.10/delta-build/linux-x64/C3-Code.AppImage";
        const deltaKey = `${versionKey}.from-${baselineSha.slice(0, 12)}.zst`;
        const manifestV10: typeof ConveneRelease.Type = {
          version: "0.1.0-convene.10",
          build_id: "delta-build",
          packages: [
            {
              platform: "linux-x64",
              version_key: versionKey,
              size: targetBuf.length,
              sha256: targetSha,
              deltas: [
                {
                  format: "zstd-patch",
                  from_sha256: baselineSha,
                  version_key: deltaKey,
                  size: patchBuf.length,
                  sha256: patchSha,
                },
              ],
            },
          ],
        };
        const manifestV11: typeof ConveneRelease.Type = {
          ...manifestV10,
          version: "0.1.0-convene.11",
          build_id: "delta-build-11",
        };
        const activeManifest = yield* Ref.make<typeof ConveneRelease.Type>(manifestV10);

        const served: Array<string> = [];
        const route = HttpRouter.addAll([
          HttpRouter.route("GET", "/pilot/downloads/release.json", () =>
            Ref.get(activeManifest).pipe(Effect.map((m) => HttpServerResponse.jsonUnsafe(m))),
          ),
          HttpRouter.route("GET", `/pilot/downloads/file/${deltaKey}`, () => {
            served.push("delta");
            return Effect.succeed(HttpServerResponse.uint8Array(patchBuf));
          }),
          HttpRouter.route("GET", `/pilot/downloads/file/${versionKey}`, () => {
            served.push("full");
            return Effect.succeed(HttpServerResponse.uint8Array(targetBuf));
          }),
        ]);
        const serverContext = yield* Layer.build(
          HttpRouter.serve(route, { disableListenLog: true }).pipe(
            Layer.provideMerge(NodeHttpServer.layerTest),
          ),
        );
        const server = Context.get(serverContext, HttpServer.HttpServer);
        const clientContext = yield* Layer.build(FetchHttpClient.layer);
        const h = yield* harness({
          http: Context.get(clientContext, HttpClient.HttpClient),
          t3Home,
          appImagePath,
        });
        const runInstallIpc = (expectedVersion?: string) =>
          installUpdate
            .handler(expectedVersion)
            .pipe(
              Effect.provideService(DesktopUpdates.DesktopUpdates, h.updates),
              Effect.flatMap(Schema.decodeUnknownEffect(DesktopUpdateActionResultSchema)),
            );

        yield* h.updates.configure;
        const { changes } = yield* h.updates.subscribe;
        const ready = yield* changes.pipe(
          Stream.filter((state) => state.status === "available"),
          Stream.runHead,
          Effect.forkChild,
        );
        const baseUrl = `${HttpServer.formatAddress(server.address)}/pilot`;
        yield* SubscriptionRef.set(h.source, baseUrl);
        yield* Fiber.join(ready);

        // 1) Download via static delta stages the verified candidate without replacing the AppImage yet.
        assert.isTrue((yield* h.updates.getState).convene?.appImageDeltaPilot);
        const deltaDownload = yield* h.updates.download;
        assert.isTrue(deltaDownload.accepted);
        assert.isTrue(deltaDownload.completed);
        assert.equal(deltaDownload.state.status, "downloaded");
        assert.equal(deltaDownload.state.downloadedVersion, "0.1.0-convene.10");
        assert.deepEqual(served, ["delta"]);
        assert.deepEqual(h.opened, []);
        assert.equal(yield* Effect.promise(() => sha256File(appImagePath)), baselineSha);

        // 2) Unversioned install, shared remote/recovery installPrepared, and wrong version all reject.
        assert.isFalse((yield* h.updates.install).accepted);
        assert.isFalse((yield* runInstallIpc(undefined)).accepted);
        const preparedRejected = yield* h.updates.installPrepared("0.1.0-convene.10");
        assert.isFalse(preparedRejected.accepted);
        assert.isTrue(preparedRejected.failed);
        assert.isFalse((yield* runInstallIpc("0.1.0-convene.99")).accepted);
        assert.equal(yield* Effect.promise(() => sha256File(appImagePath)), baselineSha);

        // 3) Re-checking the same release keeps the staged download ready; a newer release invalidates it.
        const sameCheck = yield* h.updates.check("menu");
        assert.equal(sameCheck.state.status, "downloaded");
        assert.equal(sameCheck.state.downloadedVersion, "0.1.0-convene.10");

        yield* Ref.set(activeManifest, manifestV11);
        const changedCheck = yield* h.updates.check("manual");
        assert.equal(changedCheck.state.status, "available");
        assert.isNull(changedCheck.state.downloadedVersion);
        assert.isFalse((yield* runInstallIpc("0.1.0-convene.10")).accepted);
        assert.equal(yield* Effect.promise(() => sha256File(appImagePath)), baselineSha);

        // 4) Re-stage 0.1.0-convene.10 and install through the real Web IPC confirm path.
        yield* Ref.set(activeManifest, manifestV10);
        yield* h.updates.check("manual");
        assert.isTrue((yield* h.updates.download).completed);
        const installed = yield* runInstallIpc("0.1.0-convene.10");
        assert.isTrue(installed.accepted);
        assert.isTrue(installed.completed);
        assert.equal(installed.state.status, "up-to-date");
        assert.isNull(installed.state.downloadedVersion);
        assert.isNull(installed.state.availableVersion);
        assert.include(installed.state.message, "Quit and reopen");
        assert.equal(yield* Effect.promise(() => sha256File(appImagePath)), targetSha);
        // Re-confirming or re-checking the already-applied release must not re-offer install/download.
        assert.isFalse((yield* runInstallIpc("0.1.0-convene.10")).accepted);
        const afterInstallCheck = yield* h.updates.check("menu");
        assert.equal(afterInstallCheck.state.status, "up-to-date");
        assert.isNull(afterInstallCheck.state.downloadedVersion);
        assert.include(afterInstallCheck.state.message, "Quit and reopen");

        // 5) Corrupted baseline falls back to full when a newer release arrives; a tampered staged
        //    candidate fails safely without touching the installed AppImage, and retrying recovers.
        const corrupted = Buffer.from(baselineBuf);
        corrupted[128] = (corrupted[128] ?? 0) ^ 0xff;
        yield* Effect.promise(() => NodeFSP.writeFile(appImagePath, corrupted));
        const corruptedSha = yield* Effect.promise(() => sha256File(appImagePath));
        yield* Ref.set(activeManifest, manifestV11);
        yield* h.updates.check("manual");
        const fallbackDownload = yield* h.updates.download;
        assert.isTrue(fallbackDownload.completed);
        assert.equal(fallbackDownload.state.status, "downloaded");
        assert.equal(fallbackDownload.state.downloadedVersion, "0.1.0-convene.11");

        const pilotRoot = NodePath.join(t3Home, "runtime", "appimage-delta-pilot");
        const findStagedPart = async (root: string): Promise<string> => {
          for (const entry of await NodeFSP.readdir(root, { withFileTypes: true })) {
            const full = NodePath.join(root, entry.name);
            if (entry.isDirectory()) {
              const nested = await findStagedPart(full);
              if (nested) return nested;
            } else if (entry.name === "candidate.AppImage.part") {
              return full;
            }
          }
          return "";
        };
        const stagedFile = yield* Effect.promise(() => findStagedPart(pilotRoot));
        assert.isNotEmpty(stagedFile);
        yield* Effect.promise(() => NodeFSP.writeFile(stagedFile, "corrupted-before-install"));
        const failedInstall = yield* runInstallIpc("0.1.0-convene.11");
        assert.isTrue(failedInstall.accepted);
        assert.isFalse(failedInstall.completed);
        assert.equal(failedInstall.state.status, "error");
        assert.equal(failedInstall.state.errorContext, "install");
        assert.isNull(failedInstall.state.downloadedVersion);
        assert.isTrue(failedInstall.state.canRetry);
        assert.equal(yield* Effect.promise(() => sha256File(appImagePath)), corruptedSha);

        assert.isTrue((yield* h.updates.download).completed);
        const recovered = yield* runInstallIpc("0.1.0-convene.11");
        assert.isTrue(recovered.accepted);
        assert.isTrue(recovered.completed);
        assert.equal(recovered.state.status, "up-to-date");
        assert.isNull(recovered.state.downloadedVersion);
        assert.equal(yield* Effect.promise(() => sha256File(appImagePath)), targetSha);
        assert.deepEqual(served, ["delta", "delta", "full", "full"]);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.live(
  "cancels and isolates an in-flight AppImage download when switching paired platforms so old cleanup cannot corrupt the new download",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dir = yield* Effect.acquireRelease(
          Effect.promise(() =>
            NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "c3-convene-switch-")),
          ),
          (path) => Effect.promise(() => NodeFSP.rm(path, { recursive: true, force: true })),
        );
        const baselineBuf = Buffer.alloc(64 * 1024);
        for (let i = 0; i < baselineBuf.length; i += 64) {
          NodeCrypto.createHash("sha512").update(`sw:${i}`).digest().copy(baselineBuf, i, 0, 64);
        }
        const targetBBuf = Buffer.from(baselineBuf);
        Buffer.from("Platform-B-0.1.0-convene.20".repeat(16)).copy(targetBBuf, 2048);

        const appImagePath = NodePath.join(dir, "C3-Code.AppImage");
        const targetBPath = NodePath.join(dir, "target-b.AppImage");
        const patchBPath = NodePath.join(dir, "delta-b.zst");
        const t3Home = NodePath.join(dir, "t3home");
        yield* Effect.promise(async () => {
          await NodeFSP.writeFile(appImagePath, baselineBuf);
          await NodeFSP.writeFile(targetBPath, targetBBuf);
          const encoded = NodeChildProcess.spawnSync(
            "zstd",
            ["-q", "-3", "-T1", `--patch-from=${appImagePath}`, targetBPath, "-o", patchBPath],
            { encoding: "utf8" },
          );
          if (encoded.status !== 0) throw new Error(encoded.stderr);
        });
        const patchBBuf = yield* Effect.promise(() => NodeFSP.readFile(patchBPath));
        const baselineSha = yield* Effect.promise(() => sha256File(appImagePath));
        const targetBSha = yield* Effect.promise(() => sha256File(targetBPath));
        const patchBSha = yield* Effect.promise(() => sha256File(patchBPath));

        const manifestA: typeof ConveneRelease.Type = {
          version: "0.1.0-convene.10",
          build_id: "build-a",
          packages: [
            {
              platform: "linux-x64",
              version_key: "versions/0.1.0-convene.10/build-a/linux-x64/C3-Code.AppImage",
              size: targetBBuf.length,
              sha256: "a".repeat(64),
              deltas: [
                {
                  format: "zstd-patch",
                  from_sha256: baselineSha,
                  version_key: "versions/0.1.0-convene.10/build-a/linux-x64/delta-a.zst",
                  size: 1024,
                  sha256: "b".repeat(64),
                },
              ],
            },
          ],
        };
        const manifestB: typeof ConveneRelease.Type = {
          version: "0.1.0-convene.20",
          build_id: "build-b",
          packages: [
            {
              platform: "linux-x64",
              version_key: "versions/0.1.0-convene.20/build-b/linux-x64/C3-Code.AppImage",
              size: targetBBuf.length,
              sha256: targetBSha,
              deltas: [
                {
                  format: "zstd-patch",
                  from_sha256: baselineSha,
                  version_key: "versions/0.1.0-convene.20/build-b/linux-x64/delta-b.zst",
                  size: patchBBuf.length,
                  sha256: patchBSha,
                },
              ],
            },
          ],
        };

        const oldDeltaStarted = yield* Deferred.make<void>();
        const releaseOldDelta = yield* Deferred.make<void>();
        const oldDeltaInterrupted = yield* Ref.make(false);
        let oldDeltaAborted = false;

        const http = HttpClient.make((request, _url, signal) =>
          Effect.gen(function* () {
            if (request.url.endsWith("/a/downloads/release.json")) {
              return HttpClientResponse.fromWeb(request, Response.json(manifestA));
            }
            if (request.url.endsWith("/b/downloads/release.json")) {
              return HttpClientResponse.fromWeb(request, Response.json(manifestB));
            }
            if (request.url.includes("/a/downloads/file/")) {
              signal.addEventListener("abort", () => {
                oldDeltaAborted = true;
              });
              yield* Deferred.succeed(oldDeltaStarted, undefined);
              yield* Deferred.await(releaseOldDelta);
              return HttpClientResponse.fromWeb(request, new Response(null, { status: 503 }));
            }
            if (request.url.endsWith("/delta-b.zst")) {
              return HttpClientResponse.fromWeb(
                request,
                new Response(patchBBuf, {
                  status: 200,
                  headers: { "Content-Length": String(patchBBuf.length) },
                }),
              );
            }
            if (request.url.endsWith("/C3-Code.AppImage")) {
              return HttpClientResponse.fromWeb(
                request,
                new Response(targetBBuf, {
                  status: 200,
                  headers: { "Content-Length": String(targetBBuf.length) },
                }),
              );
            }
            return HttpClientResponse.fromWeb(request, new Response(null, { status: 404 }));
          }).pipe(
            Effect.onInterrupt(() =>
              request.url.includes("/a/downloads/file/")
                ? Ref.set(oldDeltaInterrupted, true)
                : Effect.void,
            ),
          ),
        );

        const h = yield* harness({ http, t3Home, appImagePath });
        yield* h.updates.configure;
        const { changes } = yield* h.updates.subscribe;
        const readyA = yield* changes.pipe(
          Stream.filter(
            (s) => s.status === "available" && s.convene?.baseUrl?.endsWith("/a") === true,
          ),
          Stream.runHead,
          Effect.forkChild,
        );
        yield* SubscriptionRef.set(h.source, "https://platform.example/a");
        yield* Fiber.join(readyA);

        // Start download on Platform A and pause it mid-flight.
        const oldDownloadFiber = yield* h.updates.download.pipe(Effect.forkChild);
        yield* Deferred.await(oldDeltaStarted);

        // Switch to Platform B while Platform A's download is still in flight.
        const readyB = yield* changes.pipe(
          Stream.filter(
            (s) => s.status === "available" && s.convene?.baseUrl?.endsWith("/b") === true,
          ),
          Stream.runHead,
          Effect.forkChild,
        );
        yield* SubscriptionRef.set(h.source, "https://platform.example/b");
        yield* Fiber.join(readyB);

        // Old download should be actively cancelled on switch, and Platform B download must succeed cleanly.
        const downloadB = yield* h.updates.download;
        assert.isTrue(downloadB.accepted);
        assert.isTrue(downloadB.completed);
        assert.equal(downloadB.state.status, "downloaded");
        assert.equal(downloadB.state.downloadedVersion, "0.1.0-convene.20");

        // Without ever releasing releaseOldDelta, oldDownloadFiber must finish via cancellation.
        const oldResult = yield* Fiber.join(oldDownloadFiber);
        assert.isFalse(oldResult.accepted);
        assert.isFalse(oldResult.completed);
        assert.isTrue(yield* Ref.get(oldDeltaInterrupted));
        assert.isTrue(oldDeltaAborted);

        const pilotRoot = NodePath.join(t3Home, "runtime", "appimage-delta-pilot");
        const remainingDirs = yield* Effect.promise(() => NodeFSP.readdir(pilotRoot));
        assert.deepEqual(remainingDirs, ["gen-2-2"]);

        const stateAfter = yield* h.updates.getState;
        assert.equal(stateAfter.status, "downloaded");
        assert.equal(stateAfter.downloadedVersion, "0.1.0-convene.20");
        assert.equal(stateAfter.convene?.baseUrl, "https://platform.example/b");

        const installedB = yield* installUpdate
          .handler("0.1.0-convene.20")
          .pipe(
            Effect.provideService(DesktopUpdates.DesktopUpdates, h.updates),
            Effect.flatMap(Schema.decodeUnknownEffect(DesktopUpdateActionResultSchema)),
          );
        assert.isTrue(installedB.accepted);
        assert.isTrue(installedB.completed);
        assert.equal(installedB.state.status, "up-to-date");
        assert.equal(yield* Effect.promise(() => sha256File(appImagePath)), targetBSha);
        assert.deepEqual(yield* Effect.promise(() => NodeFSP.readdir(pilotRoot)), []);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.live(
  "isolates staging directories so a late uninterruptible failure from a previous platform cannot delete the new platform's staged candidate",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dir = yield* Effect.acquireRelease(
          Effect.promise(() =>
            NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "c3-convene-latefail-")),
          ),
          (path) => Effect.promise(() => NodeFSP.rm(path, { recursive: true, force: true })),
        );
        const baselineBuf = Buffer.alloc(64 * 1024, 0x33);
        const targetBBuf = Buffer.alloc(64 * 1024, 0x44);
        const appImagePath = NodePath.join(dir, "C3-Code.AppImage");
        const targetBPath = NodePath.join(dir, "target-b.AppImage");
        const t3Home = NodePath.join(dir, "t3home");
        yield* Effect.promise(async () => {
          await NodeFSP.writeFile(appImagePath, baselineBuf);
          await NodeFSP.writeFile(targetBPath, targetBBuf);
        });
        const baselineSha = yield* Effect.promise(() => sha256File(appImagePath));
        const targetBSha = yield* Effect.promise(() => sha256File(targetBPath));

        const manifestA: typeof ConveneRelease.Type = {
          version: "0.1.0-convene.10",
          build_id: "build-a",
          packages: [
            {
              platform: "linux-x64",
              version_key: "versions/0.1.0-convene.10/build-a/linux-x64/C3-Code.AppImage",
              size: targetBBuf.length,
              sha256: "a".repeat(64),
              deltas: [
                {
                  format: "zstd-patch",
                  from_sha256: baselineSha,
                  version_key: "versions/0.1.0-convene.10/build-a/linux-x64/delta-a.zst",
                  size: 1024,
                  sha256: "b".repeat(64),
                },
              ],
            },
          ],
        };
        const manifestB: typeof ConveneRelease.Type = {
          version: "0.1.0-convene.20",
          build_id: "build-b",
          packages: [
            {
              platform: "linux-x64",
              version_key: "versions/0.1.0-convene.20/build-b/linux-x64/C3-Code.AppImage",
              size: targetBBuf.length,
              sha256: targetBSha,
              deltas: [
                {
                  format: "zstd-patch",
                  from_sha256: "c".repeat(64),
                  version_key: "versions/0.1.0-convene.20/build-b/linux-x64/delta-b.zst",
                  size: 1024,
                  sha256: "d".repeat(64),
                },
              ],
            },
          ],
        };

        const oldStarted = yield* Deferred.make<void>();
        let releaseOld!: () => void;
        const oldGate = new Promise<void>((resolve) => {
          releaseOld = resolve;
        });

        const http = HttpClient.make((request) =>
          Effect.gen(function* () {
            if (request.url.endsWith("/a/downloads/release.json")) {
              return HttpClientResponse.fromWeb(request, Response.json(manifestA));
            }
            if (request.url.endsWith("/b/downloads/release.json")) {
              return HttpClientResponse.fromWeb(request, Response.json(manifestB));
            }
            if (request.url.includes("/a/downloads/file/")) {
              yield* Deferred.succeed(oldStarted, undefined);
              // Simulate a driver/socket call that ignores interruption and fails after switching.
              yield* Effect.uninterruptible(Effect.promise(() => oldGate));
              return HttpClientResponse.fromWeb(request, new Response(null, { status: 500 }));
            }
            if (request.url.includes("/b/downloads/file/")) {
              return HttpClientResponse.fromWeb(
                request,
                new Response(targetBBuf, {
                  status: 200,
                  headers: { "Content-Length": String(targetBBuf.length) },
                }),
              );
            }
            return HttpClientResponse.fromWeb(request, new Response(null, { status: 404 }));
          }),
        );

        const h = yield* harness({ http, t3Home, appImagePath });
        yield* h.updates.configure;
        const { changes } = yield* h.updates.subscribe;
        const readyA = yield* changes.pipe(
          Stream.filter(
            (s) => s.status === "available" && s.convene?.baseUrl?.endsWith("/a") === true,
          ),
          Stream.runHead,
          Effect.forkChild,
        );
        yield* SubscriptionRef.set(h.source, "https://platform.example/a");
        yield* Fiber.join(readyA);

        const oldFiber = yield* h.updates.download.pipe(Effect.forkChild);
        yield* Deferred.await(oldStarted);

        const readyB = yield* changes.pipe(
          Stream.filter(
            (s) => s.status === "available" && s.convene?.baseUrl?.endsWith("/b") === true,
          ),
          Stream.runHead,
          Effect.forkChild,
        );
        yield* SubscriptionRef.set(h.source, "https://platform.example/b");
        yield* Fiber.join(readyB);

        const downloadB = yield* h.updates.download;
        assert.isTrue(downloadB.completed);
        assert.equal(downloadB.state.status, "downloaded");
        assert.equal(downloadB.state.downloadedVersion, "0.1.0-convene.20");

        // Now let the uninterruptible Platform A failure finish and run its cleanup.
        releaseOld();
        const oldResult = yield* Fiber.join(oldFiber);
        assert.isFalse(oldResult.accepted);
        assert.isFalse(oldResult.completed);

        // Platform B's state, staged candidate, and install must remain untouched.
        const current = yield* h.updates.getState;
        assert.equal(current.status, "downloaded");
        assert.equal(current.downloadedVersion, "0.1.0-convene.20");
        assert.isNull(current.errorContext);

        const installedB = yield* installUpdate
          .handler("0.1.0-convene.20")
          .pipe(
            Effect.provideService(DesktopUpdates.DesktopUpdates, h.updates),
            Effect.flatMap(Schema.decodeUnknownEffect(DesktopUpdateActionResultSchema)),
          );
        assert.isTrue(installedB.accepted);
        assert.isTrue(installedB.completed);
        assert.equal(installedB.state.status, "up-to-date");
        assert.equal(yield* Effect.promise(() => sha256File(appImagePath)), targetBSha);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);
