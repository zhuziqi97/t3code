import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  MessageId,
  RunId,
  RuntimeRequestId,
  NodeId,
  IsoDateTime,
  ProjectId,
  ProviderTurnId,
  ProviderSessionId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2AppThread,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ApplicationStoredEvent } from "@t3tools/contracts/applicationEvent";
import type { ConveneProjectConfiguration } from "@t3tools/contracts/convene";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Queue from "effect/Queue";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as PlatformError from "effect/PlatformError";
import * as TestClock from "effect/testing/TestClock";
import * as Socket from "effect/socket/Socket";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import packageJson from "../../package.json" with { type: "json" };
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as EventStore from "../persistence/OrchestrationEventStore.ts";
import * as ConveneConfiguration from "./ConveneConfiguration.ts";
import * as ConveneConnection from "./ConveneConnection.ts";
import * as ConveneControlHeartbeat from "./ConveneControlHeartbeat.ts";
import * as ConveneMcp from "./ConveneMcp.ts";
import * as ConveneNative from "./ConveneNative.ts";
import * as ConvenePlatform from "./ConvenePlatform.ts";
import * as ConveneWorkspaces from "./ConveneWorkspaces.ts";
import * as DesktopTelemetryReceiver from "../resourceTelemetry/DesktopTelemetryReceiver.ts";

const decode = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

type RetryPeer = "ready" | "reject" | "close-before-report-ack";

const withRetryFixture = <A, E, R>(
  verify: (fixture: Effect.Success<ReturnType<typeof retryFixture>>) => Effect.Effect<A, E, R>,
  options?: RetryFixtureOptions,
) =>
  retryFixture(options).pipe(
    Effect.flatMap(verify),
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-convene-retry-" }).pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
    Effect.scoped,
    Effect.provide(TestClock.layer()),
  );

interface RetryFixtureOptions {
  readonly minor?: 2 | 4;
  readonly relay?: boolean;
  readonly preauth?: boolean;
  readonly initialMode?: RetryPeer;
}

const retryFixture = Effect.fnUntraced(function* (options?: RetryFixtureOptions) {
  const platformChanges = yield* PubSub.unbounded<ConvenePlatform.ConnectionChange>();
  const requests = yield* Queue.unbounded<"ws" | "refresh">();
  const phases = yield* Queue.unbounded<string>();
  const platformClose = yield* Queue.unbounded<number>();
  const relayClose = yield* Queue.unbounded<number>();
  const relayReady = yield* Queue.unbounded<void>();
  const relayClosed = yield* Queue.unbounded<void>();
  const cappedRetryCancelled = yield* Deferred.make<void>();
  let paired = true;
  let platformMode: RetryPeer = options?.initialMode ?? "ready";
  let refreshFailureAt = Number.POSITIVE_INFINITY;
  let handoffs = 0;

  const routes = Layer.mergeAll(
    HttpRouter.add(
      "GET",
      "/api/v1/execution-runners/ws",
      Effect.gen(function* () {
        yield* Queue.offer(requests, "ws");
        if (platformMode === "reject") return HttpServerResponse.empty({ status: 503 });
        const { upgrade } = yield* HttpServerRequest.HttpServerRequest;
        const socket = yield* upgrade;
        const reader = yield* socket.reader;
        const writer = yield* socket.writer;
        const send = (frame: object) => writer.write(JSON.stringify(frame));
        yield* Stream.fromQueue(platformClose).pipe(
          Stream.runForEach((code) => writer.write(new Socket.CloseEvent(code))),
          Effect.forkScoped,
        );
        while (true) {
          for (const frame of yield* reader.pull) {
            const message = yield* decode(frame);
            if (message.TYPE === "HELLO") {
              yield* send({
                TYPE: "HELLO_ACK",
                PAYLOAD: {
                  HEARTBEAT_INTERVAL_SECONDS: 15,
                  CONNECTION_ID: "10000000-0000-4000-8000-000000000001",
                  SELECTED_PROTOCOL: { MAJOR: 1, MINOR: options?.minor ?? 4 },
                  ...(options?.preauth ? { CAPABILITIES: ["PREAUTH_V1"] } : {}),
                },
              });
            }
            if (message.TYPE === "TARGETS_REPORT") {
              if (platformMode === "close-before-report-ack") {
                yield* writer.write(new Socket.CloseEvent(1012));
                return HttpServerResponse.empty();
              }
              yield* send({
                TYPE: "TARGETS_REPORT_ACK",
                PAYLOAD: { REPORT_ID: message.MESSAGE_ID, CONFIGURATIONS: [] },
              });
            }
            if (message.TYPE === "HEARTBEAT") {
              yield* send({ TYPE: "HEARTBEAT_ACK", PAYLOAD: {} });
            }
          }
        }
      }),
    ),
    HttpRouter.add(
      "GET",
      "/_convene/runner/control",
      Effect.gen(function* () {
        const socket = yield* (yield* HttpServerRequest.HttpServerRequest).upgrade;
        const reader = yield* socket.reader;
        const writer = yield* socket.writer;
        const [first] = yield* reader.pull;
        const hello = yield* decode(first);
        assert.equal(hello.TYPE, "RUNNER_HELLO");
        if (options?.preauth && platformMode === "reject")
          assert.equal(hello.RESUME_TOKEN, "local-resume");
        yield* writer.write(
          JSON.stringify({
            TYPE: "RUNNER_READY",
            VERSION: 1,
            RUNNER_ID: "runner",
            CONNECTION_ID: "20000000-0000-4000-8000-000000000002",
            RESUME_TOKEN: "local-resume",
            HEARTBEAT_INTERVAL_SECONDS: 15,
            HEARTBEAT_TIMEOUT_SECONDS: 35,
            CAPABILITIES: options?.preauth
              ? ["NO_HEARTBEAT_V1", "SESSION_LEASE_V1", "LONG_SESSION_LEASE_V1", "PREAUTH_V1"]
              : ["NO_HEARTBEAT_V1"],
          }),
        );
        if (options?.preauth) {
          const CONNECTION_ID = "20000000-0000-4000-8000-000000000002";
          const LEASE_ID = "40000000-0000-4000-8000-000000000004";
          yield* writer.writeAll([
            JSON.stringify({
              TYPE: "PREAUTH_SYNC",
              CONNECTION_ID,
              REVISION: 1,
              GRANT_IDS: ["30000000-0000-4000-8000-000000000003"],
            }),
            JSON.stringify({
              TYPE: "LEASE_UPSERT",
              CONNECTION_ID,
              LEASE_ID,
              REMOTE_SESSION_ID: "50000000-0000-4000-8000-000000000005",
              REVISION: 1,
              EXPIRES_AT: "1970-01-01T00:01:00Z",
              PREAUTH: { permit: "invalid", proof: "invalid" },
            }),
          ]);
          const [received] = yield* reader.pull;
          assert.deepInclude(yield* decode(received), {
            TYPE: "LEASE_ACK",
            LEASE_ID,
            PREAUTH_DENIED: true,
          });
        }
        yield* Queue.offer(relayReady, undefined);
        const code = yield* Queue.take(relayClose);
        yield* writer.write(new Socket.CloseEvent(code));
        yield* Effect.exit(reader.pull);
        yield* Queue.offer(relayClosed, undefined);
        return HttpServerResponse.empty();
      }),
    ),
  );
  const serverContext = yield* Layer.build(
    HttpRouter.serve(routes, { disableListenLog: true, disableLogger: true }).pipe(
      Layer.provideMerge(NodeHttpServer.layerTest),
    ),
  );
  const server = Context.get(serverContext, HttpServer.HttpServer);
  const baseUrl = HttpServer.formatAddress(server.address);
  const dependencies = Layer.mergeAll(
    Layer.succeed(HttpServer.HttpServer, server),
    FetchHttpClient.layer,
    DesktopTelemetryReceiver.layerTest({ setConveneUpdateSource: () => Effect.void }),
    Layer.mock(EnvironmentAuth.EnvironmentAuth)({ revokeSession: () => Effect.succeed(true) }),
    Layer.mock(ConvenePlatform.ConvenePlatform)({
      readConnection: Effect.sync(() =>
        paired
          ? Option.some({ baseUrl, runnerId: "runner", refreshCredential: "test" })
          : Option.none(),
      ),
      changes: platformChanges,
      installationKey: Effect.succeed("AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE"),
      accessToken: Effect.gen(function* () {
        if ((yield* Clock.currentTimeMillis) < refreshFailureAt) return "access";
        yield* Queue.offer(requests, "refresh");
        return yield* new ConvenePlatform.ConvenePlatformError({
          operation: "execution-runner-tokens/refresh",
          status: 503,
        });
      }),
      request: (path) =>
        Effect.gen(function* () {
          if (options?.preauth && path === "execution-runners/preauth/register")
            return {
              issuer: baseUrl,
              runner_id: "runner",
              issuer_jwk: { kty: "EC", crv: "P-256", x: "x", y: "y" },
              revision: 1,
              grant_ids: ["30000000-0000-4000-8000-000000000003"],
            } as never;
          assert.equal(path, "execution-runners/relay-control/handoff");
          handoffs++;
          if (!options?.relay) {
            return yield* new ConvenePlatform.ConvenePlatformError({
              operation: path,
              status: 409,
            });
          }
          // The fixture bypasses the HTTP handoff decoder to use a loopback WS peer.
          return {
            relay_url: baseUrl.replace(/^http:/, "ws:") + "/_convene/runner/control",
            token: "local-handoff",
            expires_at: DateTime.add(yield* DateTime.now, { seconds: 30 }),
          } as never;
        }),
    }),
    Layer.mock(ConveneMcp.ConveneMcp)({
      configure: () => Effect.void,
      setSynchronizer: () => Effect.void,
    }),
    Layer.mock(ConveneConfiguration.ConveneConfiguration)({ record: () => Effect.void }),
    Layer.mock(ProjectStore.ProjectStoreV2)({ list: () => Effect.succeed([]) }),
    Layer.mock(ProjectionStore.ProjectionStoreV2)({}),
    Layer.mock(ConveneWorkspaces.ConveneWorkspaces)({ changes: Stream.empty }),
    Layer.mock(EventStore.OrchestrationEventStore)({
      eventLogId: "test",
      holdsCursor: () => true,
      latestApplicationSequence: Effect.succeed(0),
      streamApplicationEvents: () => Stream.empty,
      streamProjectedApplicationEvents: () => Stream.empty,
    }),
    Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
      getEnvironmentId: Effect.succeed(EnvironmentId.make("test-environment")),
    }),
    Layer.mock(ConveneNative.ConveneNative)({}),
  );
  const clock = yield* Clock.Clock;
  const context = yield* Layer.build(
    ConveneConnection.layer.pipe(Layer.provide(dependencies)),
  ).pipe(
    Effect.provideService(Clock.Clock, {
      ...clock,
      sleep: (duration) =>
        clock
          .sleep(duration)
          .pipe(
            Effect.onInterrupt(() =>
              Duration.toMillis(duration) === 30_000
                ? Deferred.succeed(cappedRetryCancelled, undefined)
                : Effect.void,
            ),
          ),
    }),
  );
  const connection = Context.get(context, ConveneConnection.ConveneConnection);
  yield* Stream.runForEach(connection.changes, ({ phase }) => Queue.offer(phases, phase)).pipe(
    Effect.forkScoped,
  );
  const phase = (expected: string) =>
    Stream.fromQueue(phases).pipe(
      Stream.filter((value) => value === expected),
      Stream.runHead,
    );
  return {
    requests,
    phase,
    platformClose: (code: number) => Queue.offer(platformClose, code),
    relayClose: (code: number) =>
      Queue.offer(relayClose, code).pipe(Effect.andThen(Queue.take(relayClosed))),
    relayReady: Queue.take(relayReady),
    cappedRetryCancelled: Deferred.await(cappedRetryCancelled),
    platformMode: (mode: RetryPeer) =>
      Effect.sync(() => {
        platformMode = mode;
      }),
    refreshFailureAt: (time: number) =>
      Effect.sync(() => {
        refreshFailureAt = time;
      }),
    reconnect: PubSub.publish(platformChanges, "manual"),
    unpair: Effect.sync(() => {
      paired = false;
    }).pipe(Effect.andThen(PubSub.publish(platformChanges, undefined))),
    handoffs: Effect.sync(() => handoffs),
  };
});

it.live("resumes the authorized relay before the first lease while the platform is offline", () =>
  withRetryFixture(
    (fixture) =>
      Effect.gen(function* () {
        yield* fixture.phase("online");
        yield* fixture.relayReady;
        yield* fixture.platformMode("reject");
        yield* fixture.platformClose(1012);
        yield* fixture.phase("offline");
        yield* fixture.relayClose(1012);
        yield* TestClock.adjust("3 seconds");
        yield* fixture.relayReady;
        assert.equal(yield* fixture.handoffs, 1);
      }),
    { relay: true, preauth: true },
  ),
);

it.live("bounds fast platform failures across a 905-second disconnect", () =>
  withRetryFixture((fixture) =>
    Effect.gen(function* () {
      yield* fixture.phase("online");
      assert.equal(yield* Queue.take(fixture.requests), "ws");
      yield* fixture.platformMode("reject");
      yield* fixture.refreshFailureAt(870_000);
      yield* fixture.platformClose(1012);
      yield* fixture.phase("offline");

      const counts = { ws: 0, refresh: 0 };
      const firstRetries: number[] = [];
      const clock = yield* TestClock.testClockWith(Effect.succeed);
      for (;;) {
        const wakeAt = clock.stateUnsafe().sleeps[0]?.[0];
        if (wakeAt === undefined) return yield* Effect.die("Expected a platform retry");
        if (wakeAt > 905_000) break;
        yield* TestClock.setTime(wakeAt);
        counts[yield* Queue.take(fixture.requests)]++;
        yield* fixture.phase("offline");
        if (firstRetries.length < 6) firstRetries.push(wakeAt / 1000);
      }
      yield* TestClock.setTime(905_000);
      assert.deepEqual(
        { counts, firstRetries },
        {
          counts: { ws: 31, refresh: 1 },
          firstRetries: [3, 9, 21, 45, 75, 105],
        },
      );
      for (const time of [915_000, 945_000]) {
        assert.equal(clock.stateUnsafe().sleeps[0]?.[0], time);
        yield* TestClock.setTime(time);
        assert.equal(yield* Queue.take(fixture.requests), "refresh");
        yield* fixture.phase("offline");
        assert.equal(yield* Queue.size(fixture.requests), 0);
      }
    }),
  ),
);

it.live("resets platform retry on sync or manual reconnect, including legacy peers", () =>
  withRetryFixture(
    (fixture) =>
      Effect.gen(function* () {
        const clock = yield* TestClock.testClockWith(Effect.succeed);
        const failedAttempt = () =>
          Effect.gen(function* () {
            assert.equal(yield* Queue.take(fixture.requests), "ws");
            yield* fixture.phase("offline");
          });
        yield* failedAttempt();
        assert.equal(clock.currentTimeMillisUnsafe(), 0);
        yield* fixture.platformMode("close-before-report-ack");
        yield* TestClock.setTime(3_000);
        yield* failedAttempt();
        assert.equal(clock.stateUnsafe().sleeps[0]?.[0], 9_000);
        yield* TestClock.setTime(9_000);
        yield* failedAttempt();
        assert.equal(clock.stateUnsafe().sleeps[0]?.[0], 21_000);

        yield* fixture.platformMode("reject");
        yield* fixture.reconnect;
        yield* failedAttempt();
        assert.equal(clock.currentTimeMillisUnsafe(), 9_000);
        assert.equal(clock.stateUnsafe().sleeps[0]?.[0], 12_000);

        yield* fixture.platformMode("ready");
        yield* TestClock.setTime(12_000);
        assert.equal(yield* Queue.take(fixture.requests), "ws");
        yield* fixture.phase("online");
        yield* fixture.platformClose(1012);
        yield* fixture.phase("offline");
        assert.equal(clock.stateUnsafe().sleeps[0]?.[0], 15_000);
        yield* TestClock.setTime(15_000);
        assert.equal(yield* Queue.take(fixture.requests), "ws");
        yield* fixture.phase("online");
        yield* TestClock.setTime(21_000);
        assert.equal(yield* Queue.size(fixture.requests), 0);
      }),
    { minor: 2, initialMode: "reject" },
  ),
);

it.live.each(["revoked", "replaced", "unpaired"] as const)(
  "stops a sleeping platform retry when the pairing is %s",
  (stop) =>
    withRetryFixture(
      (fixture) =>
        Effect.gen(function* () {
          const clock = yield* TestClock.testClockWith(Effect.succeed);
          assert.equal(yield* Queue.take(fixture.requests), "ws");
          yield* fixture.phase("online");
          yield* fixture.relayReady;
          yield* fixture.platformMode("reject");
          yield* fixture.platformClose(1012);
          yield* fixture.phase("offline");
          for (const time of [3_000, 9_000, 21_000, 45_000]) {
            yield* TestClock.setTime(time);
            assert.equal(yield* Queue.take(fixture.requests), "ws");
            yield* fixture.phase("offline");
          }
          assert.equal(yield* fixture.handoffs, 1);
          assert.equal(clock.stateUnsafe().sleeps[0]?.[0], 75_000);

          if (stop === "unpaired") {
            yield* fixture.unpair;
            yield* fixture.phase("unpaired");
          } else {
            yield* fixture.relayClose(stop === "revoked" ? 4003 : 4009);
          }
          yield* fixture.cappedRetryCancelled;
          assert.equal(clock.currentTimeMillisUnsafe(), 45_000);
          yield* TestClock.setTime(106_000);
          assert.equal(yield* Queue.size(fixture.requests), 0);
          assert.isEmpty(clock.stateUnsafe().sleeps);
          assert.equal(yield* fixture.handoffs, 1);

          if (stop === "unpaired") return;
          yield* fixture.platformMode("ready");
          yield* fixture.reconnect;
          if (stop === "replaced") {
            assert.equal(yield* Queue.take(fixture.requests), "ws");
            yield* fixture.phase("online");
          } else {
            yield* fixture.phase("offline");
            assert.equal(yield* Queue.size(fixture.requests), 0);
          }
        }),
      { relay: true },
    ),
);

const decodeBuildId = Schema.decodeUnknownEffect(Schema.String);

it.effect("keeps control heartbeat deadlines independent", () =>
  Effect.gen(function* () {
    const platform = yield* ConveneControlHeartbeat.make();
    const relay = yield* ConveneControlHeartbeat.make();
    yield* platform.start;
    yield* relay.start;
    const platformWatch = yield* platform.watch.pipe(Effect.flip, Effect.forkScoped);
    const relayWatch = yield* relay.watch.pipe(Effect.flip, Effect.forkScoped);

    yield* TestClock.adjust("15 seconds");
    yield* relay.acknowledge;
    yield* TestClock.adjust("20 seconds");
    assert.equal((yield* Fiber.join(platformWatch)).code, "HEARTBEAT_TIMEOUT");
    assert.isUndefined(relayWatch.pollUnsafe());

    yield* TestClock.adjust("15 seconds");
    assert.equal((yield* Fiber.join(relayWatch)).code, "HEARTBEAT_TIMEOUT");
  }).pipe(Effect.scoped),
);

const decodeReportedTargets = Schema.decodeUnknownEffect(
  Schema.Struct({
    PROJECTS: Schema.Array(
      Schema.Struct({
        NATIVE_PROJECT_ID: Schema.String,
        AVAILABILITY: Schema.String,
        UNAVAILABLE_REASON: Schema.NullOr(
          Schema.Struct({ CODE: Schema.String, MESSAGE: Schema.String }),
        ),
      }),
    ),
    TARGETS: Schema.Array(
      Schema.Struct({
        NATIVE_PROJECT_ID: Schema.String,
        NATIVE_WORKSPACE_KEY: Schema.String,
        AVAILABILITY: Schema.String,
      }),
    ),
  }),
);

it.live("gates a prepared worktree's first MCP lease on its matching control ACK", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("first-mcp-project");
    const threadId = ThreadId.make("first-mcp-thread");
    const now = yield* DateTime.now;
    const thread: OrchestrationV2AppThread = {
      id: threadId,
      projectId,
      title: "First MCP",
      createdBy: "agent",
      creationSource: "mcp",
      providerInstanceId: ProviderInstanceId.make("codex"),
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: null },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: "worktree",
      worktreePath: `${process.cwd()}/prepared`,
      activeProviderThreadId: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    };
    const target = {
      target_id: "first-target",
      native_workspace_key: "prepared-worktree",
      path: thread.worktreePath,
      workspace_display_name: "Prepared worktree",
      branch: thread.branch,
      availability: "AVAILABLE" as const,
    };
    const configuration: ConveneProjectConfiguration = {
      runner_id: "runner",
      runner_name: "Controlled",
      client_project_id: "platform-project",
      project: { native_project_id: projectId, display_name: "First MCP" },
      targets: [],
      bindings: [],
      mcp_enabled: true,
      mcp_scope_modules: [],
      mcp_capabilities: { code_graph_enabled: true, forge_enabled: true, issue_enabled: true },
      mcp_scope_details: [],
      binding_module_details: [],
    };
    const reported = { ...configuration, targets: [target] };
    const reports = yield* Queue.unbounded<{ id: unknown; payload: unknown }>();
    const stored = yield* Queue.unbounded<ReadonlyArray<ConveneProjectConfiguration>>();
    const control = yield* Queue.unbounded<object | Socket.CloseEvent>();
    const platformChanges = yield* PubSub.unbounded<ConvenePlatform.ConnectionChange>();
    let cachedEnabled = true;
    let cacheReads = 0;
    const agy = ProviderDriverKind.make("antigravity");
    let workspacePrepared = false;
    let rememberedKey: string | null = null;
    let rememberCount = 0;
    let reportCount = 0;
    const serverContext = yield* Layer.build(
      HttpRouter.serve(
        HttpRouter.add(
          "GET",
          "/api/v1/execution-runners/ws",
          Effect.gen(function* () {
            const socket = yield* (yield* HttpServerRequest.HttpServerRequest).upgrade;
            const { pull } = yield* socket.reader;
            const writer = yield* socket.writer;
            const send = (message: object) => writer.write(JSON.stringify(message));
            yield* Stream.fromQueue(control).pipe(
              Stream.runForEach((message) =>
                message instanceof Socket.CloseEvent ? writer.write(message) : send(message),
              ),
              Effect.forkScoped,
            );
            while (true)
              for (const frame of yield* pull) {
                const message = yield* decode(frame);
                if (message.TYPE === "HELLO")
                  yield* send({
                    TYPE: "HELLO_ACK",
                    PAYLOAD: {
                      HEARTBEAT_INTERVAL_SECONDS: 15,
                      CONNECTION_ID: "10000000-0000-4000-8000-000000000001",
                      SELECTED_PROTOCOL: { MAJOR: 1, MINOR: 0 },
                    },
                  });
                if (message.TYPE === "TARGETS_REPORT") {
                  reportCount++;
                  yield* Queue.offer(reports, { id: message.MESSAGE_ID, payload: message.PAYLOAD });
                }
              }
          }),
        ),
        { disableListenLog: true },
      ).pipe(Layer.provideMerge(NodeHttpServer.layerTest)),
    );
    const server = Context.get(serverContext, HttpServer.HttpServer);
    const dependencies = Layer.mergeAll(
      Layer.succeed(HttpServer.HttpServer, server),
      FetchHttpClient.layer,
      Layer.mock(EnvironmentAuth.EnvironmentAuth)({ revokeSession: () => Effect.succeed(true) }),
      Layer.mock(ProjectionStore.ProjectionStoreV2)({ getThread: () => Effect.succeed(thread) }),
      Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
        getEnvironmentId: Effect.succeed(EnvironmentId.make("test-environment")),
      }),
      Layer.mock(ConveneNative.ConveneNative)({}),
      Layer.mock(ConvenePlatform.ConvenePlatform)({
        readConnection: Effect.succeedSome({
          baseUrl: HttpServer.formatAddress(server.address),
          runnerId: "runner",
          refreshCredential: "controlled",
        }),
        accessToken: Effect.succeed("controlled"),
        changes: platformChanges,
      }),
      Layer.mock(ProjectStore.ProjectStoreV2)({
        list: () =>
          Effect.succeed([
            {
              projectId,
              title: "First MCP",
              hasCustomTitle: true,
              workspaceRoot: process.cwd(),
              defaultModelSelection: null,
              defaultThreadEnvMode: null,
              autoPull: false,
              pinnedAt: null,
              archivedAt: null,
              faviconPath: null,
              projectIcon: null,
              trackedFolders: [],
              scripts: [],
              createdAt: IsoDateTime.make("2026-10-28T00:00:00.000Z"),
              updatedAt: IsoDateTime.make("2026-10-28T00:00:00.000Z"),
              deletedAt: null,
            },
          ]),
      }),
      Layer.mock(EventStore.OrchestrationEventStore)({
        eventLogId: "test",
        holdsCursor: () => true,
        latestApplicationSequence: Effect.succeed(0),
        streamApplicationEvents: () => Stream.never,
        streamProjectedApplicationEvents: () => Stream.never,
      }),
      Layer.mock(ConveneWorkspaces.ConveneWorkspaces)({
        list: () =>
          Effect.sync(() =>
            workspacePrepared
              ? [
                  {
                    projectId,
                    key: target.native_workspace_key,
                    path: target.path!,
                    branch: target.branch,
                    displayName: target.workspace_display_name,
                    available: true,
                  },
                ]
              : [],
          ),
        threadKey: () => Effect.sync(() => rememberedKey),
        rememberThread: (_projectId, _threadId, key) =>
          Effect.sync(() => {
            rememberedKey = key;
            rememberCount++;
          }),
        changes: Stream.never,
      }),
      Layer.mock(ConveneConfiguration.ConveneConfiguration)({
        cachedMcpEnabled: (id) =>
          Effect.sync(() => {
            assert.equal(id, projectId);
            cacheReads++;
            return cachedEnabled;
          }),
        record: (values) => Queue.offer(stored, values).pipe(Effect.asVoid),
      }),
      DesktopTelemetryReceiver.layerTest(),
    );
    yield* Effect.gen(function* () {
      const connection = yield* ConveneConnection.ConveneConnection;
      const broker = yield* ConveneMcp.ConveneMcp;
      const ack = (id: unknown, configurations: ReadonlyArray<ConveneProjectConfiguration>) =>
        Queue.offer(control, {
          TYPE: "TARGETS_REPORT_ACK",
          PAYLOAD: { REPORT_ID: id, CONFIGURATIONS: configurations },
        });
      const initial = yield* Queue.take(reports);
      yield* ack(initial.id, [configuration]);
      yield* connection.changes.pipe(
        Stream.filter((state) => state.phase === "online"),
        Stream.take(1),
        Stream.runDrain,
      );
      yield* Queue.take(stored);
      workspacePrepared = true;
      const preparing = yield* broker.prepare(threadId, "first-session").pipe(Effect.forkScoped);
      const first = yield* Queue.take(reports);
      assert.ok(
        (yield* decodeReportedTargets(first.payload)).TARGETS.some(
          (item) => item.NATIVE_WORKSPACE_KEY === target.native_workspace_key,
        ),
      );
      yield* ack("unrelated-report", [reported]);
      yield* Queue.take(stored);
      assert.equal(preparing.pollUnsafe(), undefined);
      assert.equal(rememberCount, 0);
      yield* ack(first.id, [reported]);
      const contribution = (yield* Fiber.join(preparing)).additionalServers.convene!;
      yield* Queue.take(stored);
      assert.equal(rememberedKey, target.native_workspace_key);
      assert.equal(rememberCount, 1);
      assert.deepEqual(
        (yield* broker.prepare(threadId, "first-session")).additionalServers.convene,
        contribution,
      );
      assert.equal(reportCount, 2);
      yield* broker.release(threadId, "first-session");
      assert.equal(
        (yield* broker.forward(
          HttpServerRequest.fromWeb(
            new Request(contribution.endpoint, {
              headers: { Authorization: contribution.authorizationHeader },
            }),
          ),
        )).status,
        401,
      );

      yield* ack("catalog-without-worktree", [configuration]);
      yield* Queue.take(stored);
      const cancelled = yield* broker
        .prepare(threadId, "cancelled-session")
        .pipe(Effect.forkScoped);
      const cancelledReport = yield* Queue.take(reports);
      yield* Fiber.interrupt(cancelled);
      yield* ack(cancelledReport.id, [reported]);
      yield* Queue.take(stored);
      assert.equal(rememberCount, 2);
      assert.isDefined(
        (yield* broker.prepare(threadId, "retry-session")).additionalServers.convene,
      );
      assert.equal(reportCount, 3);

      yield* ack("catalog-before-revocation", [configuration]);
      yield* Queue.take(stored);
      const revoked = yield* broker.prepare(threadId, "revoked-session").pipe(Effect.forkScoped);
      const revokedReport = yield* Queue.take(reports);
      yield* ack(revokedReport.id, [{ ...reported, mcp_enabled: false }]);
      assert.equal(
        (yield* Fiber.join(revoked).pipe(Effect.flip)).category,
        "workspace_unavailable",
      );
      yield* Queue.take(stored);
      assert.equal(rememberCount, 3);

      const inherit = { additionalServers: {}, reservedAgentMcpServers: [] };
      assert.deepEqual(yield* broker.prepare(threadId, "disabled", agy), inherit);
      yield* ack("empty-catalog", []);
      yield* Queue.take(stored);
      assert.deepEqual(yield* broker.prepare(threadId, "not-reported", agy), inherit);
      assert.equal(cacheReads, 0);
      yield* ack("catalog-before-disconnect", [configuration]);
      yield* Queue.take(stored);
      const disconnected = yield* broker
        .prepare(threadId, "disconnected-session")
        .pipe(Effect.forkScoped);
      yield* Queue.take(reports);
      yield* Queue.offer(control, new Socket.CloseEvent(1012));
      const failure = yield* Fiber.join(disconnected).pipe(Effect.flip);
      assert.equal(failure.category, "workspace_unavailable");
      yield* connection.changes.pipe(
        Stream.filter((state) => state.phase === "offline"),
        Stream.take(1),
        Stream.runDrain,
      );
      assert.deepEqual(
        yield* broker.prepare(threadId, "other", ProviderDriverKind.make("codex")),
        inherit,
      );
      assert.equal(cacheReads, 0);
      assert.deepEqual(yield* broker.prepare(threadId, "offline", agy), {
        additionalServers: {},
        reservedAgentMcpServers: ["convene"],
      });
      assert.equal(cacheReads, 1);
      cachedEnabled = false;
      assert.deepEqual(yield* broker.prepare(threadId, "offline-disabled", agy), inherit);
      assert.equal(rememberCount, 3);
    }).pipe(
      Effect.provide(
        ConveneConnection.layer.pipe(
          Layer.provideMerge(ConveneMcp.layer),
          Layer.provide(dependencies),
        ),
      ),
    );
  }).pipe(
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-first-mcp-" }).pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
    Effect.scoped,
    Effect.provide(TestClock.layer()),
  ),
);

const controlCases = [
  [0, false],
  [1, false],
  [2, false],
  [2, true],
  [3, false],
  [4, false],
] as const;

it.live.each(controlCases)("control protocol 1.%s (timeout: %s)", ([minor, heartbeatTimeout]) =>
  Effect.gen(function* () {
    const cacheStarted = yield* Deferred.make<void>();
    const releaseCache = yield* Deferred.make<void>();
    const dataBound = yield* Deferred.make<void>();
    const dataResults = yield* Queue.unbounded<Record<string, unknown>>();
    const cloudBound = yield* Deferred.make<void>();
    const cloudClosed = yield* Deferred.make<void>();
    const notificationWaitingForToken = yield* Deferred.make<void>();
    const notificationTokenReady = yield* Deferred.make<void>();
    let holdNotification = false;
    let acknowledgeHeartbeats = true;
    let failDataToken = false;
    let tokenReads = 0;
    const updateSource = yield* Deferred.make<string>();
    const workspaceReported = yield* Deferred.make<void>();
    const workspaceChanges = yield* PubSub.unbounded<void>();
    const notices = yield* Queue.unbounded<{ path: string; body: Schema.Json }>();
    const turnId = ProviderTurnId.make("running-turn");
    const question = {
      id: RuntimeRequestId.make("blocking"),
      providerTurnId: turnId,
      responseCapability: {
        type: "live" as const,
        providerSessionId: ProviderSessionId.make("live"),
      },
      status: "pending" as const,
      kind: "user_input" as const,
    };
    const projectChanges = yield* PubSub.unbounded<ApplicationStoredEvent>();
    const platformChanges = yield* PubSub.unbounded<ConvenePlatform.ConnectionChange>();
    const heartbeats = yield* Queue.unbounded<void>();
    const reports = yield* Queue.unbounded<Schema.Json>();
    const control = yield* Queue.unbounded<object | Socket.CloseEvent>();
    const applied = yield* Queue.unbounded<ReadonlyArray<ConvenePlatform.Configuration>>();
    let mcpSynchronize: Parameters<ConveneMcp.ConveneMcp["Service"]["setSynchronizer"]>[0] = null;
    const wrongAck = yield* Deferred.make<void>();
    const releaseAck = yield* Deferred.make<void>();
    const projectId = ProjectId.make("recovery-report-project");
    let workspaceKey = "root";
    let available = true;
    let title = "Recovery report";
    let includeProject = false;
    let includeBrokenProject = false;
    let scanFailure = true;
    const brokenProjectId = ProjectId.make("unreadable-project");
    const brokenRoot = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
      prefix: "t3-convene-scan-error-",
    });
    let updatedAt = IsoDateTime.make("2026-10-22T00:00:00.000Z");
    let reverse = false;
    let externalKey: string | null = null;
    let holdAck = false;
    let reportCount = 0;
    let helloCount = 0;
    let hello: Record<string, unknown> = {};
    const handoffs = yield* Queue.unbounded<Schema.Json>();
    const configuration: ConveneProjectConfiguration = {
      runner_id: "runner",
      runner_name: "Controlled",
      client_project_id: "platform-project",
      project: { native_project_id: projectId, display_name: title },
      targets: [],
      bindings: [],
      mcp_enabled: true,
      mcp_scope_modules: [],
      mcp_capabilities: { code_graph_enabled: true, forge_enabled: true, issue_enabled: true },
      mcp_scope_details: [],
      binding_module_details: [],
    };
    let configurations: ReadonlyArray<ConveneProjectConfiguration> = [configuration];
    const routes = Layer.mergeAll(
      HttpRouter.add(
        "GET",
        "/api/v1/execution-runners/ws",
        Effect.gen(function* () {
          const socket = yield* (yield* HttpServerRequest.HttpServerRequest).upgrade;
          const { pull } = yield* socket.reader;
          const writer = yield* socket.writer;
          const send = (message: object) => writer.write(JSON.stringify(message));
          yield* Stream.fromQueue(control).pipe(
            Stream.runForEach((message) =>
              message instanceof Socket.CloseEvent ? writer.write(message) : send(message),
            ),
            Effect.forkScoped,
          );
          let dataChannelRequested = false;
          const connectionId =
            helloCount === 0
              ? "10000000-0000-4000-8000-000000000001"
              : "20000000-0000-4000-8000-000000000002";
          while (true)
            for (const frame of yield* pull) {
              const message = yield* decode(frame);
              if (message.TYPE === "DATA_CHANNEL_RESULT") yield* Queue.offer(dataResults, message);
              if (message.TYPE === "HELLO") {
                helloCount++;
                hello = message.PAYLOAD as Record<string, unknown>;
                assert.equal(hello.ENVIRONMENT_ID, "test-environment");
                assert.deepEqual(hello.CAPABILITIES, [
                  "PEER_LINK_V1",
                  "PREAUTH_V1",
                  "P2P_V1",
                  "P2P_TRICKLE_V1",
                ]);
                assert.deepEqual(hello.SUPPORTED_PROTOCOLS, [{ MAJOR: 1, MAX_MINOR: 4 }]);
                yield* send({
                  TYPE: "OPEN_DATA_CHANNEL",
                  REQUEST_ID: "before-ack",
                  CONNECTION_ID: connectionId,
                  KIND: "HTTP",
                  REPORT_THRESHOLD_MS: 0,
                });
                yield* send({
                  TYPE: "HELLO_ACK",
                  PAYLOAD: {
                    HEARTBEAT_INTERVAL_SECONDS: 15,
                    CONNECTION_ID: connectionId,
                    SELECTED_PROTOCOL: { MAJOR: 1, MINOR: helloCount === 1 ? minor : 0 },
                  },
                });
              }
              if (message.TYPE === "HEARTBEAT") {
                assert.equal(message.PROTOCOL_VERSION, 1);
                assert.deepEqual(message.PAYLOAD, {});
                if (acknowledgeHeartbeats) yield* send({ TYPE: "HEARTBEAT_ACK", PAYLOAD: {} });
                yield* Queue.offer(heartbeats, undefined);
              }
              if (message.TYPE === "TARGETS_REPORT") {
                reportCount++;
                if (holdAck) {
                  yield* send({
                    TYPE: "TARGETS_REPORT_ACK",
                    PAYLOAD: { REPORT_ID: "unrelated-report", CONFIGURATIONS: configurations },
                  });
                  yield* Deferred.succeed(wrongAck, undefined);
                  yield* Deferred.await(releaseAck);
                  holdAck = false;
                }
                yield* send({
                  TYPE: "TARGETS_REPORT_ACK",
                  PAYLOAD: { REPORT_ID: message.MESSAGE_ID, CONFIGURATIONS: configurations },
                });
                yield* Queue.offer(reports, message.PAYLOAD as Schema.Json);
                const report = yield* decodeReportedTargets(message.PAYLOAD);
                if (report.TARGETS.some((target) => target.NATIVE_WORKSPACE_KEY === "rebound-key"))
                  yield* Deferred.succeed(workspaceReported, undefined);
                if (!dataChannelRequested) {
                  dataChannelRequested = true;
                  yield* Deferred.await(cacheStarted);
                  yield* send({
                    TYPE: "OPEN_DATA_CHANNEL",
                    REQUEST_ID: "read",
                    CONNECTION_ID: connectionId,
                    KIND: "HTTP",
                  });
                }
              }
            }
        }),
      ),
      HttpRouter.add(
        "GET",
        "/api/v1/execution-runners/data",
        Effect.gen(function* () {
          const socket = yield* (yield* HttpServerRequest.HttpServerRequest).upgrade;
          const { pull } = yield* socket.reader;
          while (true)
            for (const frame of yield* pull) {
              if ((yield* decode(frame)).TYPE === "BIND_DATA_CHANNEL") {
                const message = yield* decode(frame);
                if (message.REQUEST_ID === "read") yield* Deferred.succeed(dataBound, undefined);
                return yield* Effect.never;
              }
            }
        }),
      ),
      HttpRouter.add(
        "GET",
        "/data",
        Effect.gen(function* () {
          const socket = yield* (yield* HttpServerRequest.HttpServerRequest).upgrade;
          const { pull } = yield* socket.reader;
          const handshake: Array<Record<string, unknown>> = [];
          while (handshake.length < 2)
            for (const frame of yield* pull) handshake.push(yield* decode(frame));
          assert.deepEqual(handshake[0], { TYPE: "AUTHENTICATE", TOKEN: "one-use-token" });
          const binding = handshake[1];
          assert.include(binding, {
            TYPE: "BIND_DATA_CHANNEL",
            REQUEST_ID: "cloud",
            CONNECTION_ID: "10000000-0000-4000-8000-000000000001",
          });
          yield* Deferred.succeed(cloudBound, undefined);
          yield* Effect.exit(pull);
          yield* Deferred.succeed(cloudClosed, undefined);
          return HttpServerResponse.empty();
        }),
      ),
    );
    const serverContext = yield* Layer.build(
      HttpRouter.serve(routes, { disableListenLog: true }).pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
      ),
    );
    const server = Context.get(serverContext, HttpServer.HttpServer);
    const dependencies = Layer.mergeAll(
      Layer.succeed(HttpServer.HttpServer, server),
      FetchHttpClient.layer,
      Layer.mock(EnvironmentAuth.EnvironmentAuth)({ revokeSession: () => Effect.succeed(true) }),
      Layer.mock(ConvenePlatform.ConvenePlatform)({
        readConnection: Effect.succeedSome({
          baseUrl: HttpServer.formatAddress(server.address),
          runnerId: "runner",
          refreshCredential: "credential",
        }),
        request: (path, body) =>
          Effect.gen(function* () {
            if (path === "execution-runners/relay-control/handoff") {
              yield* Queue.offer(handoffs, Effect.isEffect(body) ? yield* body : body);
              return yield* new ConvenePlatform.ConvenePlatformError({
                operation: path,
                status: 409,
                code: "RELAY_DIRECT_UNAVAILABLE",
              });
            }
            if (holdNotification) {
              yield* Deferred.succeed(notificationWaitingForToken, undefined);
              yield* Deferred.await(notificationTokenReady);
            }
            yield* Queue.offer(notices, { path, body: Effect.isEffect(body) ? yield* body : body });
            return yield* new ConvenePlatform.ConvenePlatformError({
              operation: path,
              status: 503,
            });
          }),
        accessToken: Effect.suspend(() => {
          tokenReads++;
          return failDataToken
            ? Effect.fail(
                new ConvenePlatform.ConvenePlatformError({
                  operation: "refresh",
                  cause: new Error("controlled token failure"),
                }),
              )
            : Effect.succeed("access");
        }),
        changes: platformChanges,
      }),
      Layer.mock(ConveneMcp.ConveneMcp)({
        configure: (values) => Queue.offer(applied, values ?? []).pipe(Effect.asVoid),
        setSynchronizer: (next) =>
          Effect.sync(() => {
            mcpSynchronize = next;
          }),
      }),
      Layer.mock(ProjectStore.ProjectStoreV2)({
        get: (id) =>
          Effect.succeedSome({
            projectId: id,
            title: "Release work",
            hasCustomTitle: true,
          } as ProjectStore.ProjectRow),
        list: () =>
          Effect.succeed(
            includeProject
              ? [
                  {
                    projectId,
                    title,
                    hasCustomTitle: true,
                    workspaceRoot: process.cwd(),
                    defaultModelSelection: null,
                    defaultThreadEnvMode: null,
                    autoPull: false,
                    pinnedAt: null,
                    archivedAt: null,
                    faviconPath: null,
                    projectIcon: null,
                    trackedFolders: [],
                    scripts: [],
                    createdAt: IsoDateTime.make("2026-10-22T00:00:00.000Z"),
                    updatedAt,
                    deletedAt: null,
                  },
                ]
              : [],
          ).pipe(
            Effect.map((items) =>
              includeBrokenProject && items[0]
                ? [
                    ...items,
                    {
                      ...items[0],
                      projectId: brokenProjectId,
                      workspaceRoot: brokenRoot,
                      title: "Unreadable project",
                    },
                  ]
                : items,
            ),
          ),
      }),
      Layer.mock(ProjectionStore.ProjectionStoreV2)({
        findThread: (id) =>
          Effect.succeed({
            id,
            projectId,
            title:
              id === "notification-thread"
                ? "Prepare Android"
                : id === "second-manual-thread"
                  ? "Review the desktop package"
                  : "Private first message",
            conveneManuallyNamed:
              id === "notification-thread" || id === "second-manual-thread" ? true : undefined,
            deletedAt: null,
          } as OrchestrationV2AppThread),
        getThreadRecords: () =>
          Effect.succeed({
            runtimeRequests: [question],
            providerTurns: [{ id: turnId, status: "running" }],
          } as never),
      }),
      Layer.mock(EventStore.OrchestrationEventStore)({
        eventLogId: "test",
        holdsCursor: () => true,
        latestApplicationSequence: Effect.succeed(0),
        streamApplicationEvents: () => Stream.fromPubSub(projectChanges),
        streamProjectedApplicationEvents: ({ filter, project }) =>
          Stream.fromPubSub(projectChanges).pipe(
            Stream.filter((stored) => filter?.(stored) ?? true),
            Stream.map(project),
          ),
      }),
      Layer.mock(ConveneWorkspaces.ConveneWorkspaces)({
        list: (requestedId) =>
          requestedId === brokenProjectId
            ? scanFailure
              ? Effect.fail(
                  new ConveneWorkspaces.ConveneWorkspaceError({
                    projectId: brokenProjectId,
                    cause: PlatformError.systemError({
                      _tag: "PermissionDenied",
                      module: "FileSystem",
                      method: "access",
                      pathOrDescriptor: brokenRoot,
                    }),
                  }),
                )
              : Effect.succeed([
                  {
                    projectId: brokenProjectId,
                    key: "root",
                    path: brokenRoot,
                    branch: null,
                    displayName: "Unreadable project",
                    available: true,
                  },
                ])
            : Effect.sync(() => {
                const items = [
                  {
                    projectId,
                    key: workspaceKey,
                    path: process.cwd(),
                    branch: "main",
                    displayName: "Recovery report",
                    available,
                  },
                  {
                    projectId,
                    key: "other",
                    path: process.cwd(),
                    branch: null,
                    displayName: "Other",
                    available: true,
                  },
                ];
                if (externalKey !== null)
                  items.push({
                    projectId,
                    key: externalKey,
                    path: `${process.cwd()}/external`,
                    branch: "external",
                    displayName: "External worktree",
                    available: true,
                  });
                return reverse ? items.toReversed() : items;
              }),
        changes: Stream.fromPubSub(workspaceChanges),
      }),
      Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
        getEnvironmentId: Effect.succeed(EnvironmentId.make("test-environment")),
      }),
      Layer.mock(ConveneNative.ConveneNative)({}),
      Layer.mock(ConveneConfiguration.ConveneConfiguration)({
        record: () =>
          Deferred.succeed(cacheStarted, undefined).pipe(
            Effect.andThen(Deferred.await(releaseCache)),
          ),
      }),
    );
    yield* Effect.gen(function* () {
      const connection = yield* ConveneConnection.ConveneConnection;
      yield* Deferred.await(dataBound);
      // A failed approval delivery must not stop a subsequent completion or control work.
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("notification-thread");
      const publish = (event: OrchestrationV2DomainEvent) =>
        PubSub.publish(projectChanges, { sequence: 1, commandId: null, event });
      const approval = {
        id: RuntimeRequestId.make("request"),
        nodeId: NodeId.make("node"),
        providerTurnId: null,
        nativeRequestRef: null,
        status: "pending" as const,
        responseCapability: { type: "message" as const },
        createdAt: now,
        resolvedAt: null,
        feedback: "private",
      };
      const request = { type: "runtime-request.updated" as const, threadId, occurredAt: now };
      yield* publish({
        ...request,
        id: EventId.make("input"),
        payload: { ...approval, kind: "user_input" },
      });
      for (const status of ["resolved", "cancelled", "expired"] as const) {
        yield* publish({
          ...request,
          id: EventId.make(status),
          payload: { ...approval, ...question, status },
        });
      }
      yield* publish({
        ...request,
        id: EventId.make("already-answered"),
        payload: { ...approval, ...question, id: RuntimeRequestId.make("answered") },
      });
      for (const id of ["question", "same-request-update"]) {
        yield* publish({ ...request, id: EventId.make(id), payload: { ...approval, ...question } });
      }
      yield* publish({
        ...request,
        id: EventId.make("resolved"),
        payload: { ...approval, kind: "command", status: "resolved" },
      });
      yield* publish({
        ...request,
        id: EventId.make("ask"),
        payload: { ...approval, kind: "command" },
      });
      const instanceId = ProviderInstanceId.make("codex");
      const run = {
        id: RunId.make("run"),
        threadId,
        ordinal: 1,
        providerInstanceId: instanceId,
        modelSelection: { instanceId, model: null },
        providerThreadId: null,
        userMessageId: MessageId.make("message"),
        rootNodeId: null,
        activeAttemptId: null,
        requestedAt: now,
        startedAt: now,
        completedAt: now,
        checkpointId: null,
        contextHandoffId: null,
      };
      const update = { type: "run.updated" as const, threadId, occurredAt: now };
      for (const status of ["interrupted", "failed", "cancelled"] as const) {
        yield* publish({ ...update, id: EventId.make(status), payload: { ...run, status } });
      }
      yield* publish({
        ...update,
        id: EventId.make("checkpoint"),
        occurredAt: DateTime.add(now, { seconds: 1 }),
        payload: { ...run, status: "completed" },
      });
      yield* publish({
        ...update,
        id: EventId.make("finish"),
        payload: { ...run, status: "completed" },
      });
      const details =
        minor >= 2 ? { thread_title: "Prepare Android", project_name: "Release work" } : {};
      assert.deepStrictEqual(yield* Queue.take(notices), {
        path: "execution-runner-notifications",
        body: {
          kind: "user_input_required",
          event_id: "question",
          thread_id: threadId,
          ...details,
        },
      });
      assert.deepStrictEqual(yield* Queue.take(notices), {
        path: "execution-runner-notifications",
        body: { kind: "approval_required", event_id: "ask", thread_id: threadId, ...details },
      });
      assert.deepStrictEqual(yield* Queue.take(notices), {
        path: "execution-runner-notifications",
        body: { kind: "task_completed", event_id: "finish", thread_id: threadId, ...details },
      });
      if (minor >= 2) {
        for (const [id, title] of [
          ["second-manual-thread", "Review the desktop package"],
          ["automatic-title", undefined],
        ] as const) {
          const other = ThreadId.make(id);
          yield* publish({
            ...update,
            threadId: other,
            id: EventId.make(id),
            payload: { ...run, threadId: other, status: "completed" },
          });
          assert.deepStrictEqual(yield* Queue.take(notices), {
            path: "execution-runner-notifications",
            body: {
              kind: "task_completed",
              event_id: id,
              thread_id: other,
              ...(title ? { thread_title: title, project_name: "Release work" } : {}),
            },
          });
        }
      }
      assert.equal(hello.CLIENT_VERSION, packageJson.version);
      const firstInstance = yield* decodeBuildId(hello.INSTANCE_ID);
      assert.match(firstInstance, /^[\da-f-]{36}$/);
      if (minor >= 3)
        assert.deepEqual(yield* Queue.take(handoffs), {
          connection_id: "10000000-0000-4000-8000-000000000001",
          instance_id: firstInstance,
        });
      const buildId = yield* decodeBuildId(hello.RUNNER_BUILD_ID);
      assert.match(buildId, /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
      if (minor < 4) yield* Queue.take(heartbeats);
      assert.include((yield* Queue.clear(dataResults))[0], {
        REQUEST_ID: "before-ack",
        OUTCOME: "failed",
        ERROR_CODE: "INVALID_PARAMS",
      });
      failDataToken = true;
      yield* Queue.offer(control, {
        TYPE: "OPEN_DATA_CHANNEL",
        REQUEST_ID: "failed-read",
        CONNECTION_ID: "10000000-0000-4000-8000-000000000001",
        KIND: "HTTP",
        REPORT_THRESHOLD_MS: 1000,
      });
      assert.include(yield* Queue.take(dataResults), {
        TYPE: "DATA_CHANNEL_RESULT",
        REQUEST_ID: "failed-read",
        CONNECTION_ID: "10000000-0000-4000-8000-000000000001",
        OUTCOME: "failed",
        STAGE: "token",
      });
      failDataToken = false;
      assert.equal(yield* Deferred.await(updateSource), HttpServer.formatAddress(server.address));
      assert.equal((yield* connection.status).phase, "connecting");
      yield* Deferred.succeed(releaseCache, undefined);
      const online = yield* connection.changes.pipe(
        Stream.filter((s) => s.phase === "online"),
        Stream.take(1),
        Stream.runCollect,
      );
      assert.equal(online.length, 1);
      const empty = yield* decodeReportedTargets(yield* Queue.take(reports));
      assert.deepEqual(empty.PROJECTS, []);
      assert.deepEqual(empty.TARGETS, []);
      assert.equal((yield* Queue.take(applied))[0]?.mcp_enabled, true);
      const cloudEndpoint = new URL("/data", HttpServer.formatAddress(server.address));
      cloudEndpoint.protocol = "ws:";
      cloudEndpoint.hostname = "127.0.0.1";
      const cloudUrl = cloudEndpoint.toString();
      const invalid = [
        { DATA_URL: cloudUrl },
        { BIND_TOKEN: "one-use-token" },
        { DATA_URL: null, BIND_TOKEN: "one-use-token" },
        { DATA_URL: cloudUrl, BIND_TOKEN: null },
        { DATA_URL: "", BIND_TOKEN: "one-use-token" },
        { DATA_URL: cloudUrl, BIND_TOKEN: "" },
        ...[
          "https://relay.example/data",
          "ws://relay.example/data",
          "wss://user@relay.example/data",
          "wss://relay.example/data?q=1",
          "wss://relay.example/data#fragment",
          "not a url",
        ].map((DATA_URL) => ({ DATA_URL, BIND_TOKEN: "one-use-token" })),
        { DATA_URL: cloudUrl, BIND_TOKEN: "one-use-token", KIND: undefined },
        { CONNECTION_ID: "20000000-0000-4000-8000-000000000002" },
        ...(minor === 0 ? [{ DATA_URL: cloudUrl, BIND_TOKEN: "one-use-token" }] : []),
      ];
      const readsBeforeInvalid = tokenReads;
      for (const [index, fields] of invalid.entries())
        yield* Queue.offer(control, {
          TYPE: "OPEN_DATA_CHANNEL",
          REQUEST_ID: `invalid-${index}`,
          CONNECTION_ID: "10000000-0000-4000-8000-000000000001",
          KIND: "HTTP",
          REPORT_THRESHOLD_MS: 0,
          ...fields,
        });
      yield* Queue.offer(control, {
        TYPE: "CONFIGURATION_CHANGED",
        PAYLOAD: { CONFIGURATION: configuration },
      });
      yield* Queue.take(applied);
      yield* TestClock.adjust("15 seconds");
      if (minor < 4) yield* Queue.take(heartbeats);
      const rejected = yield* Queue.clear(dataResults);
      assert.equal(rejected.length, invalid.length);
      assert.equal(tokenReads, readsBeforeInvalid);
      for (const [index, result] of rejected.entries())
        assert.include(result, {
          REQUEST_ID: `invalid-${index}`,
          OUTCOME: "failed",
          ERROR_CODE: "INVALID_PARAMS",
        });
      if (minor >= 1) {
        failDataToken = true;
        yield* Queue.offer(control, {
          TYPE: "OPEN_DATA_CHANNEL",
          REQUEST_ID: "cloud",
          CONNECTION_ID: "10000000-0000-4000-8000-000000000001",
          KIND: "HTTP",
          REPORT_THRESHOLD_MS: 0,
          DATA_URL: cloudUrl,
          BIND_TOKEN: "one-use-token",
        });
        yield* Effect.raceFirst(
          Deferred.await(cloudBound),
          Queue.take(dataResults).pipe(Effect.flatMap((result) => Effect.die(result))),
        );
        yield* Queue.offer(control, {
          TYPE: "CANCEL_DATA_CHANNEL",
          REQUEST_ID: "cloud",
          CONNECTION_ID: "20000000-0000-4000-8000-000000000002",
          REPORT_THRESHOLD_MS: 0,
        });
        assert.include(yield* Queue.take(dataResults), {
          REQUEST_ID: "cloud",
          OUTCOME: "failed",
          ERROR_CODE: "INVALID_PARAMS",
        });
        assert.isFalse(yield* Deferred.isDone(cloudClosed));
        yield* Queue.offer(control, {
          TYPE: "CANCEL_DATA_CHANNEL",
          REQUEST_ID: "cloud",
          CONNECTION_ID: "10000000-0000-4000-8000-000000000001",
        });
        yield* Deferred.await(cloudClosed);
        assert.include(yield* Queue.take(dataResults), {
          REQUEST_ID: "cloud",
          OUTCOME: "cancelled",
        });
        failDataToken = false;
      }
      for (let index = 0; index < 60; index++) {
        reverse = !reverse;
        updatedAt = IsoDateTime.make("2026-10-23T00:00:00.000Z");
        yield* TestClock.adjust("15 seconds");
        if (minor < 4) yield* Queue.take(heartbeats);
        yield* Queue.offer(control, {
          TYPE: "TARGETS_REPORT_ACK",
          PAYLOAD: { REPORT_ID: `same-config:${index}`, CONFIGURATIONS: [configuration] },
        });
        assert.equal(
          (yield* Queue.take(applied))[0]?.client_project_id,
          configuration.client_project_id,
        );
      }
      includeProject = true;
      yield* connection.synchronize;
      yield* Queue.take(reports);
      assert.equal(reportCount, 2);
      const changed = { ...configuration, mcp_enabled: false };
      yield* Queue.offer(control, {
        TYPE: "CONFIGURATION_CHANGED",
        PAYLOAD: { CONFIGURATION: changed },
      });
      // The refresh ACK is ordered before the following control push.
      yield* Queue.take(applied);
      assert.equal((yield* Queue.take(applied))[0]?.mcp_enabled, false);
      configurations = [];
      holdAck = true;
      assert.ok(mcpSynchronize);
      const refresh = yield* mcpSynchronize.pipe(Effect.forkScoped);
      yield* Deferred.await(wrongAck);
      assert.equal(refresh.pollUnsafe(), undefined);
      yield* Deferred.succeed(releaseAck, undefined);
      yield* Fiber.join(refresh);
      yield* Queue.take(reports);
      assert.deepEqual(yield* Queue.take(applied), []);
      assert.deepEqual(yield* Queue.take(applied), []);
      const projectEvent = (): ApplicationStoredEvent => ({
        sequence: 1,
        eventId: EventId.make("project-update"),
        aggregateKind: "project",
        aggregateId: projectId,
        type: "project.meta-updated",
        occurredAt: updatedAt,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        payload: { projectId, title, updatedAt },
      });
      // Timestamp-only project events and worktree order do not send a catalog.
      yield* PubSub.publish(projectChanges, projectEvent());
      yield* connection.synchronize;
      yield* Queue.take(reports);
      assert.equal(reportCount, 4);
      title = "Renamed project";
      yield* PubSub.publish(projectChanges, projectEvent());
      yield* Queue.take(reports);
      assert.equal(reportCount, 5);
      includeProject = false;
      yield* PubSub.publish(projectChanges, projectEvent());
      assert.equal((yield* decodeReportedTargets(yield* Queue.take(reports))).TARGETS.length, 0);
      includeProject = true;
      yield* PubSub.publish(projectChanges, projectEvent());
      assert.equal((yield* decodeReportedTargets(yield* Queue.take(reports))).TARGETS.length, 2);
      // No project event exists for external worktree changes or directory recovery.
      externalKey = "external-worktree";
      yield* TestClock.adjust("15 seconds");
      if (minor < 4) yield* Queue.take(heartbeats);
      assert.ok(
        (yield* decodeReportedTargets(yield* Queue.take(reports))).TARGETS.some(
          (target) => target.NATIVE_WORKSPACE_KEY === externalKey,
        ),
      );
      externalKey = null;
      yield* TestClock.adjust("15 seconds");
      if (minor < 4) yield* Queue.take(heartbeats);
      assert.equal((yield* decodeReportedTargets(yield* Queue.take(reports))).TARGETS.length, 2);
      available = false;
      yield* TestClock.adjust("15 seconds");
      if (minor < 4) yield* Queue.take(heartbeats);
      assert.equal(
        (yield* decodeReportedTargets(yield* Queue.take(reports))).TARGETS.find(
          (target) => target.NATIVE_WORKSPACE_KEY === "root",
        )?.AVAILABILITY,
        "UNAVAILABLE",
      );
      available = true;
      yield* TestClock.adjust("15 seconds");
      if (minor < 4) yield* Queue.take(heartbeats);
      yield* Queue.take(reports);
      includeBrokenProject = true;
      yield* connection.synchronize;
      const isolated = yield* decodeReportedTargets(yield* Queue.take(reports));
      assert.equal(
        isolated.PROJECTS.find((p) => p.NATIVE_PROJECT_ID === brokenProjectId)?.AVAILABILITY,
        "UNAVAILABLE",
      );
      assert.equal(
        isolated.PROJECTS.find((p) => p.NATIVE_PROJECT_ID === brokenProjectId)?.UNAVAILABLE_REASON
          ?.CODE,
        "WORKSPACE_SCAN_FAILED",
      );
      assert.equal(
        isolated.PROJECTS.find((p) => p.NATIVE_PROJECT_ID === projectId)?.AVAILABILITY,
        "AVAILABLE",
      );
      assert.equal(isolated.TARGETS.filter((t) => t.NATIVE_PROJECT_ID === projectId).length, 2);
      assert.isFalse(isolated.TARGETS.some((t) => t.NATIVE_PROJECT_ID === brokenProjectId));
      assert.equal((yield* connection.status).phase, "online");
      assert.equal(helloCount, 1);
      if (minor === 4) assert.equal(yield* Queue.size(heartbeats), 0);
      scanFailure = false;
      yield* connection.synchronize;
      const recovered = yield* decodeReportedTargets(yield* Queue.take(reports));
      assert.equal(
        recovered.TARGETS.find((t) => t.NATIVE_PROJECT_ID === brokenProjectId)?.AVAILABILITY,
        "AVAILABLE",
      );
      assert.equal(helloCount, 1);
      workspaceKey = "rebound-key";
      yield* PubSub.publish(workspaceChanges, undefined);
      yield* Deferred.await(workspaceReported);
      yield* Queue.take(reports);
      const beforeReconnect = reportCount;
      assert.equal(yield* Queue.size(handoffs), 0);
      if (minor === 2 && !heartbeatTimeout) {
        holdNotification = true;
        yield* publish({
          ...update,
          id: EventId.make("waiting-for-token"),
          payload: { ...run, status: "completed" },
        });
        yield* Deferred.await(notificationWaitingForToken);
      }
      if (heartbeatTimeout || minor < 2) {
        // The control socket still receives writes. Only the peer's acknowledgements stop.
        yield* Queue.offer(control, {
          TYPE: "CONFIGURATION_CHANGED",
          PAYLOAD: { CONFIGURATION: configuration },
        });
        yield* Queue.take(applied);
        acknowledgeHeartbeats = false;
        for (let index = 0; index < 2; index++) {
          yield* TestClock.adjust("15 seconds");
          if (minor < 4) yield* Queue.take(heartbeats);
        }
        yield* TestClock.adjust("4 seconds");
        assert.equal((yield* connection.status).phase, "online");
        yield* TestClock.adjust("1 second");
        assert.equal((yield* connection.status).phase, heartbeatTimeout ? "offline" : "online");
        assert.equal(helloCount, 1);
        acknowledgeHeartbeats = true;
      }
      if (!heartbeatTimeout)
        yield* Queue.offer(control, new Socket.CloseEvent(minor >= 3 ? 4009 : 1012));
      yield* connection.changes.pipe(
        Stream.filter((s) => s.phase === "offline"),
        Stream.take(1),
        Stream.runDrain,
      );
      if (minor === 2 && !heartbeatTimeout) {
        holdNotification = false;
        yield* Deferred.succeed(notificationTokenReady, undefined);
        assert.deepStrictEqual(yield* Queue.take(notices), {
          path: "execution-runner-notifications",
          body: { kind: "task_completed", event_id: "waiting-for-token", thread_id: threadId },
        });
      }
      if (minor < 3) {
        yield* publish({
          ...update,
          id: EventId.make("offline-finish"),
          payload: { ...run, status: "completed" },
        });
        assert.deepStrictEqual(yield* Queue.take(notices), {
          path: "execution-runner-notifications",
          body: { kind: "task_completed", event_id: "offline-finish", thread_id: threadId },
        });
      }
      if (minor >= 3) {
        yield* TestClock.adjust("15 seconds");
        assert.equal(helloCount, 1);
        yield* PubSub.publish(platformChanges, "manual");
      } else {
        yield* TestClock.adjust("3 seconds");
      }
      yield* Queue.take(reports);
      yield* connection.changes.pipe(
        Stream.filter((s) => s.phase === "online"),
        Stream.take(1),
        Stream.runDrain,
      );
      assert.equal(helloCount, 2);
      if (minor >= 3) assert.notEqual(hello.INSTANCE_ID, firstInstance);
      else assert.equal(hello.INSTANCE_ID, firstInstance);
      assert.equal(reportCount, beforeReconnect + 1);
      if (minor < 3) {
        yield* publish({
          ...request,
          id: EventId.make("repeat-after-reconnect"),
          payload: { ...approval, ...question },
        });
      }
      yield* publish({
        ...request,
        id: EventId.make("ask-again"),
        payload: { ...approval, kind: "command" },
      });
      assert.deepStrictEqual(yield* Queue.take(notices), {
        path: "execution-runner-notifications",
        body: { kind: "approval_required", event_id: "ask-again", thread_id: threadId },
      });
      yield* Queue.offer(control, {
        TYPE: "OPEN_DATA_CHANNEL",
        REQUEST_ID: "cloud-after-reconnect",
        CONNECTION_ID: "20000000-0000-4000-8000-000000000002",
        KIND: "HTTP",
        REPORT_THRESHOLD_MS: 0,
        DATA_URL: cloudUrl,
        BIND_TOKEN: "one-use-token",
      });
      assert.include(yield* Queue.take(dataResults), {
        REQUEST_ID: "before-ack",
        OUTCOME: "failed",
      });
      assert.include(yield* Queue.take(dataResults), {
        REQUEST_ID: "cloud-after-reconnect",
        OUTCOME: "failed",
        ERROR_CODE: "INVALID_PARAMS",
      });
    }).pipe(
      Effect.provide(
        ConveneConnection.layer.pipe(
          Layer.provide(dependencies),
          Layer.provide(
            DesktopTelemetryReceiver.layerTest({
              setConveneUpdateSource: (baseUrl) =>
                baseUrl === null
                  ? Effect.void
                  : Deferred.succeed(updateSource, baseUrl).pipe(Effect.asVoid),
            }),
          ),
        ),
      ),
    );
  }).pipe(
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-control-" }).pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
    Effect.scoped,
    Effect.provide(TestClock.layer()),
  ),
);
