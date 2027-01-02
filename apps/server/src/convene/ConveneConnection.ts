import { CONVENE_PREAUTH_CAPABILITY, ConvenePreauthRegistration } from "@t3tools/contracts/convene";
import { installationSigner } from "@t3tools/shared/convenePreauth";
import * as NodeModule from "node:module";
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import { CONVENE_SUPPORTED_PROTOCOLS } from "@t3tools/contracts/conveneProtocol";
import {
  CONVENE_PEER_LINK_CAPABILITY,
  CONVENE_P2P_CAPABILITY,
  CONVENE_TRICKLE_CAPABILITY,
  ConveneDataControl,
  ConveneIntegrationError,
  ConveneProjectConfiguration,
  type ConveneStatus,
} from "@t3tools/contracts/convene";
import { GitCommandError } from "@t3tools/contracts/git";
import { ProviderRequestKind } from "@t3tools/contracts/providerPolicy";
import { liveQuestionRequestIds } from "@t3tools/contracts/orchestrationV2";
import type { ApplicationStoredEvent } from "@t3tools/contracts/applicationEvent";
import * as Context from "effect/Context";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Crypto from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as PubSub from "effect/PubSub";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as ServerConfig from "../config.ts";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Semaphore from "effect/Semaphore";
import * as DesktopTelemetryReceiver from "../resourceTelemetry/DesktopTelemetryReceiver.ts";
import * as Socket from "effect/socket/Socket";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as EventStore from "../persistence/OrchestrationEventStore.ts";
import packageJson from "../../package.json" with { type: "json" };
import { CONVENE_BUILD_INFO } from "../conveneBuildInfo.ts";
import * as ConvenePlatform from "./ConvenePlatform.ts";
import * as ConveneMcp from "./ConveneMcp.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ConvenePeer from "./ConvenePeer.ts";
import * as ConveneDataChannel from "./ConveneDataChannel.ts";
import * as ConveneWeb from "./ConveneWeb.ts";
import * as ConveneWorkspaces from "./ConveneWorkspaces.ts";
import * as ConveneConfiguration from "./ConveneConfiguration.ts";
import * as ConveneControlHeartbeat from "./ConveneControlHeartbeat.ts";
import * as ConveneRelayControl from "./ConveneRelayControl.ts";

const isGitCommandError = Schema.is(GitCommandError);
const CONTROL_HEARTBEAT_SECONDS = 15;
const INITIAL_PLATFORM_RETRY_SECONDS = 3;

function notificationDisplayName(value: string) {
  const singleLine = value.replace(/\s+/gu, " ").trim();
  if (!singleLine || /[/\\]/u.test(singleLine)) return undefined;
  return Array.from(singleLine).slice(0, 80).join("");
}

const ControlMessage = Schema.Struct({
  TYPE: Schema.Literals([
    "HELLO_ACK",
    "HELLO_REJECT",
    "HEARTBEAT_ACK",
    "TARGETS_REPORT_ACK",
    "CONFIGURATION_CHANGED",
  ]),
  PAYLOAD: Schema.Record(Schema.String, Schema.Unknown),
});
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodePreauthMessage = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeMessageType = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      TYPE: Schema.String,
      REQUEST_ID: Schema.optional(Schema.Unknown),
      CONNECTION_ID: Schema.optional(Schema.Unknown),
      LEASE_ID: Schema.optional(Schema.Unknown),
      REPORT_THRESHOLD_MS: Schema.optional(Schema.Unknown),
    }),
  ),
);
const decodeDataControl = Schema.decodeUnknownEffect(Schema.fromJsonString(ConveneDataControl));
const decodeControlMessage = Schema.decodeUnknownEffect(Schema.fromJsonString(ControlMessage));
const decodeHelloAck = Schema.decodeUnknownEffect(
  Schema.Struct({
    CAPABILITIES: Schema.optionalKey(Schema.Array(Schema.String)),
    HEARTBEAT_INTERVAL_SECONDS: Schema.Number,
    CONNECTION_ID: Schema.String.check(Schema.isUUID()),
    SELECTED_PROTOCOL: Schema.Struct({
      MAJOR: Schema.Literal(1),
      MINOR: Schema.Int.check(
        Schema.isBetween({ minimum: 0, maximum: CONVENE_SUPPORTED_PROTOCOLS[0].MAX_MINOR }),
      ),
    }),
  }),
);
const decodeReportAck = Schema.decodeUnknownEffect(
  Schema.Struct({
    REPORT_ID: Schema.String,
    CONFIGURATIONS: Schema.Array(ConveneProjectConfiguration),
  }),
);
const decodeConfigurationChanged = Schema.decodeUnknownEffect(
  Schema.Struct({ CONFIGURATION: ConveneProjectConfiguration }),
);

export class ConveneConnection extends Context.Service<
  ConveneConnection,
  {
    readonly status: Effect.Effect<ConveneStatus>;
    readonly changes: Stream.Stream<ConveneStatus>;
    readonly synchronize: Effect.Effect<void, ConveneIntegrationError>;
  }
>()("t3/convene/ConveneConnection") {}
type ConnectionState = Omit<ConveneStatus, "platformUrls">;
type ReportWaiter = Deferred.Deferred<void, ConveneIntegrationError>;

const isApproval = Schema.is(ProviderRequestKind);
const NotificationReceipt = Schema.Struct({ message: Schema.String });

function isRunnerNotification(stored: ApplicationStoredEvent) {
  if (!("event" in stored)) return false;
  const { event } = stored;
  if (event.type === "runtime-request.updated") {
    return (
      event.payload.kind === "user_input" ||
      (event.payload.status === "pending" && isApproval(event.payload.kind))
    );
  }
  // Checkpoint and delegation updates can re-emit an already completed run.
  return (
    event.type === "run.updated" &&
    event.payload.status === "completed" &&
    event.payload.completedAt !== null &&
    DateTime.toEpochMillis(event.payload.completedAt) === DateTime.toEpochMillis(event.occurredAt)
  );
}

/** One module owns the outward connection; native commands remain in T3 services. */
const start = Effect.fn("ConveneConnection.start")(function* (
  state: SubscriptionRef.SubscriptionRef<ConnectionState>,
  requests: Queue.Queue<ReportWaiter>,
  relay: Effect.Success<ReturnType<typeof ConveneRelayControl.make>>,
  manual: boolean,
) {
  const platform = yield* ConvenePlatform.ConvenePlatform;
  const broker = yield* ConveneMcp.ConveneMcp;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const events = yield* EventStore.OrchestrationEventStore;
  const fs = yield* FileSystem.FileSystem;
  const crypto = yield* Crypto.SecureRandom;
  const workspaces = yield* ConveneWorkspaces.ConveneWorkspaces;
  const configurationCache = yield* ConveneConfiguration.ConveneConfiguration;
  const connection = yield* platform.readConnection;
  const direct = yield* relay.reconcile(connection, manual);
  if (direct === undefined) {
    yield* SubscriptionRef.set(state, {
      phase: "unpaired",
      baseUrl: null,
      runnerId: null,
      error: null,
    });
    return yield* Effect.never;
  }
  const paired = direct.connection;
  if (direct.stopped) {
    yield* SubscriptionRef.set(state, {
      phase: "offline",
      baseUrl: paired.baseUrl,
      runnerId: paired.runnerId,
      error: "Connection unavailable. Check the platform and reconnect.",
    });
    return yield* Effect.never;
  }
  yield* SubscriptionRef.set(state, {
    phase: "connecting",
    baseUrl: paired.baseUrl,
    runnerId: paired.runnerId,
    error: null,
  });
  const url = new URL(`${paired.baseUrl.replace(/\/$/, "")}/api/v1/execution-runners/ws`);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const notificationConnection = yield* Ref.make<string | null>(null);

  // Follow this pairing across control socket reconnects. Only buffer notification IDs,
  // never a backlog of conversation events while an HTTP request is outstanding.
  yield* Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const notificationDisplay = Effect.fn("ConveneConnection.notificationDisplay")(function* (
      threadId: Parameters<typeof projections.findThread>[0],
    ) {
      const thread = yield* projections.findThread(threadId).pipe(Effect.orElseSucceed(() => null));
      if (!thread?.conveneManuallyNamed || thread.deletedAt !== null) return {};
      const threadTitle = notificationDisplayName(thread.title);
      if (!threadTitle) return {};
      const project = yield* projects.get(thread.projectId).pipe(Effect.orElseSucceed(Option.none));
      const projectName =
        Option.isSome(project) && project.value.hasCustomTitle
          ? notificationDisplayName(project.value.title)
          : undefined;
      return { thread_title: threadTitle, ...(projectName ? { project_name: projectName } : {}) };
    });
    const notified = new Set<string>();
    const afterSequence = yield* events.latestApplicationSequence;
    yield* events
      .streamProjectedApplicationEvents({
        afterSequence,
        filter: isRunnerNotification,
        project: (stored) => {
          const event = "event" in stored ? stored.event : null;
          const request = event?.type === "runtime-request.updated" ? event.payload : null;
          return {
            sequence: stored.sequence,
            input:
              request?.kind === "user_input"
                ? {
                    id: request.id,
                    turnId: request.providerTurnId,
                    live:
                      request.status === "pending" && request.responseCapability.type === "live",
                  }
                : null,
            body: event && {
              kind:
                request === null
                  ? "task_completed"
                  : request.kind === "user_input"
                    ? "user_input_required"
                    : "approval_required",
              event_id: event.id,
              thread_id: event.threadId,
            },
          };
        },
      })
      .pipe(
        Stream.runForEach(({ body, input }) =>
          Effect.gen(function* () {
            if (!body || direct.stopped) return;
            if (input) {
              const key = encodeJson([body.thread_id, input.id]);
              if (!input.live || !input.turnId) {
                notified.delete(key);
                return;
              }
              if (notified.has(key)) return;
              // A question can be answered while a previous delivery is in flight.
              const current = yield* projections.getThreadRecords(
                body.thread_id,
                ["runtimeRequests", "providerTurns"],
                {
                  providerTurnIds: [input.turnId],
                  runtimeRequestStatuses: ["pending"],
                },
              );
              if (!liveQuestionRequestIds(current).includes(input.id)) return;
              notified.add(key);
            }
            const connectionId = yield* Ref.get(notificationConnection);
            const display = connectionId === null ? {} : yield* notificationDisplay(body.thread_id);
            if (direct.stopped) return;
            yield* platform.request(
              "execution-runner-notifications",
              Ref.get(notificationConnection).pipe(
                Effect.map((current) =>
                  connectionId === current ? { ...body, ...display } : body,
                ),
              ),
              NotificationReceipt,
              paired,
            );
          }).pipe(
            Effect.timeout("10 seconds"),
            Effect.catch(() => Effect.logWarning("Convene runner notification failed.")),
          ),
        ),
      );
  }).pipe(
    Effect.tapError(() => Effect.logWarning("Convene notification stream unavailable.")),
    // oxlint-disable-next-line t3code/no-unbounded-retry -- the subscription follows the pairing scope until unpaired, individual deliveries never retry
    Effect.retry({ schedule: Schedule.spaced("3 seconds") }),
    Effect.raceFirst(Deferred.await(direct.terminated)),
    Effect.forkChild,
  );

  const requireActivePairing = Effect.suspend(() =>
    direct.stopped
      ? Effect.fail(
          new ConveneIntegrationError({ operation: "connect", code: "PAIRING_TERMINATED" }),
        )
      : Effect.void,
  );
  const authorizedPeers = ConvenePeer.sessions();
  const pairingScope = yield* Effect.scope;
  let selectedMinor: number | undefined;
  let retrySeconds = INITIAL_PLATFORM_RETRY_SECONDS;
  const connect = Effect.scoped(
    Effect.gen(function* () {
      selectedMinor = undefined;
      yield* requireActivePairing;
      const webContext = yield* Layer.build(ConveneWeb.layer);
      const token = yield* platform.accessToken;
      yield* requireActivePairing;
      const socket = yield* Socket.makeWebSocket(url.toString(), {
        openTimeout: "10 seconds",
      }).pipe(Effect.provide(NodeSocket.layerWebSocketConstructor));
      const writer = yield* socket.writer;
      const { pull } = yield* socket.reader;
      const send = (message: object) => writer.writeAll([encodeJson(message)]);
      const sendMessage = Effect.fn("ConveneConnection.sendMessage")(function* (
        type: string,
        payload: object,
        id?: string,
      ) {
        const messageId = id ?? (yield* crypto.uuidV4());
        const occurredAt = DateTime.formatIso(yield* DateTime.now);
        if (type === "HELLO") yield* requireActivePairing;
        yield* send({
          PROTOCOL_VERSION: 1,
          TYPE: type,
          MESSAGE_ID: messageId,
          OCCURRED_AT: occurredAt,
          RUNNER_ID: paired.runnerId,
          PAYLOAD: payload,
        });
      });
      const readDirectory = Effect.fn("ConveneConnection.readDirectory")(function* () {
        const current = yield* projects.list();
        const projected = yield* Effect.forEach(current, (project) =>
          Effect.gen(function* () {
            const stat = yield* fs.stat(project.workspaceRoot).pipe(Effect.option);
            const available = Option.isSome(stat) && stat.value.type === "Directory";
            const fields = {
              NATIVE_PROJECT_KIND: "t3_project",
              NATIVE_PROJECT_ID: project.projectId,
              EXECUTION_HOST_ID: "local",
              DISPLAY_NAME: project.title,
              AVAILABILITY: available ? "AVAILABLE" : "UNAVAILABLE",
              UNAVAILABLE_REASON: available
                ? null
                : {
                    CODE: "WORKSPACE_UNAVAILABLE",
                    MESSAGE: "The project directory is unavailable.",
                  },
              UPDATED_AT: project.updatedAt,
            };
            return yield* workspaces.list(project.projectId).pipe(
              Effect.map((locations) => ({
                project: fields,
                targets: locations.map((workspace) => ({
                  ...fields,
                  TARGET_ID: `t3:${paired.runnerId}:project:${project.projectId}:${workspace.key}`,
                  NATIVE_WORKSPACE_KEY: workspace.key,
                  PATH: workspace.path,
                  WORKSPACE_DISPLAY_NAME: workspace.displayName,
                  AVAILABILITY: workspace.available ? "AVAILABLE" : "UNAVAILABLE",
                  UNAVAILABLE_REASON: workspace.available
                    ? null
                    : {
                        CODE: "WORKSPACE_UNAVAILABLE",
                        MESSAGE: "This workspace is unavailable.",
                      },
                  REPOSITORY: null,
                  BRANCH: workspace.branch,
                  AGENT_TYPE: null,
                })),
              })),
              Effect.catchTags({
                ConveneWorkspaceError: Effect.fn("ConveneConnection.reportWorkspaceFailure")(
                  function* (error: ConveneWorkspaces.ConveneWorkspaceError) {
                    const gitError = isGitCommandError(error.cause) ? error.cause : undefined;
                    const cause = gitError?.cause ?? error.cause;
                    const reason = PlatformError.isPlatformError(cause)
                      ? cause.reason._tag
                      : gitError !== undefined
                        ? (gitError.reason ?? "GitCommandError")
                        : "ConveneWorkspaceError";
                    yield* Effect.logWarning("Convene project workspace scan failed", {
                      projectId: project.projectId,
                      directory: project.workspaceRoot,
                      reason,
                    });
                    return {
                      project: {
                        ...fields,
                        AVAILABILITY: "UNAVAILABLE",
                        UNAVAILABLE_REASON: {
                          CODE: "WORKSPACE_SCAN_FAILED",
                          MESSAGE: "The project's workspaces could not be read.",
                        },
                      },
                      targets: [],
                    };
                  },
                ),
              }),
            );
          }),
        );
        return {
          PROJECTS: projected
            .map((item) => item.project)
            .sort((a, b) => a.NATIVE_PROJECT_ID.localeCompare(b.NATIVE_PROJECT_ID)),
          TARGETS: projected
            .flatMap((item) => item.targets)
            .sort((a, b) => a.TARGET_ID.localeCompare(b.TARGET_ID)),
        };
      });
      type Directory = Effect.Success<ReturnType<typeof readDirectory>>;
      const sameProject = (
        left: Directory["PROJECTS"][number],
        right: Directory["PROJECTS"][number],
      ) =>
        left.NATIVE_PROJECT_ID === right.NATIVE_PROJECT_ID &&
        left.DISPLAY_NAME === right.DISPLAY_NAME &&
        left.AVAILABILITY === right.AVAILABILITY &&
        left.UNAVAILABLE_REASON?.CODE === right.UNAVAILABLE_REASON?.CODE;
      const sameDirectory = (left: Directory, right: Directory) =>
        left.PROJECTS.length === right.PROJECTS.length &&
        left.TARGETS.length === right.TARGETS.length &&
        left.PROJECTS.every((item, index) => sameProject(item, right.PROJECTS[index]!)) &&
        left.TARGETS.every((item, index) => {
          const other = right.TARGETS[index]!;
          return (
            sameProject(item, other) &&
            item.TARGET_ID === other.TARGET_ID &&
            item.NATIVE_WORKSPACE_KEY === other.NATIVE_WORKSPACE_KEY &&
            item.PATH === other.PATH &&
            item.WORKSPACE_DISPLAY_NAME === other.WORKSPACE_DISPLAY_NAME &&
            item.BRANCH === other.BRANCH
          );
        });
      let lastReported: Directory | undefined;
      const reportLock = yield* Semaphore.make(1);
      const report = Effect.fn("ConveneConnection.report")(function* (id?: string) {
        yield* reportLock.withPermit(
          Effect.gen(function* () {
            const directory = yield* readDirectory();
            if (id === undefined && lastReported && sameDirectory(lastReported, directory)) return;
            yield* sendMessage("TARGETS_REPORT", directory, id);
            lastReported = directory;
          }),
        );
      });
      const identity = yield* ServerEnvironment.ServerEnvironmentIdentity;
      const require = NodeModule.createRequire(import.meta.url);
      const available = yield* Effect.isSuccess(
        Effect.try({
          try: () => require("node-datachannel"),
          catch: () => "PeerModuleUnavailable" as const,
        }),
      );
      const peer = available
        ? ConvenePeer.make(
            paired.runnerId,
            yield* identity.getEnvironmentId,
            send,
            direct.preauth,
            authorizedPeers,
            pairingScope,
          )
        : undefined;
      yield* send({ TYPE: "AUTHENTICATE", TOKEN: token });
      yield* sendMessage("HELLO", {
        CLIENT_TYPE: "t3",
        ENVIRONMENT_ID: yield* identity.getEnvironmentId,
        CAPABILITIES: [
          CONVENE_PEER_LINK_CAPABILITY,
          CONVENE_PREAUTH_CAPABILITY,
          ...(peer ? [CONVENE_P2P_CAPABILITY, CONVENE_TRICKLE_CAPABILITY] : []),
        ],
        CLIENT_VERSION: packageJson.version,
        INSTANCE_ID: direct.instanceId,
        RUNNER_BUILD_ID:
          CONVENE_BUILD_INFO.buildId ||
          `convene-t3-${packageJson.version.replace(/[^A-Za-z0-9_-]/g, "-")}`.slice(0, 128),
        SUPPORTED_PROTOCOLS: CONVENE_SUPPORTED_PROTOCOLS,
      });
      const configurations = new Map<string, ConvenePlatform.Configuration>();
      const dataChannels = new Map<string, Fiber.Fiber<void, unknown>>();
      const pendingReports = new Map<string, ReportWaiter>();
      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          for (const waiter of pendingReports.values())
            yield* Deferred.fail(
              waiter,
              new ConveneIntegrationError({ operation: "refresh", code: "DISCONNECTED" }),
            );
          yield* broker.configure(null);
        }),
      );
      const applyConfigurations = Effect.fn("ConveneConnection.applyConfigurations")(function* (
        next: ReadonlyArray<ConvenePlatform.Configuration>,
        replace: boolean,
      ) {
        if (replace) configurations.clear();
        for (const config of next) configurations.set(config.client_project_id, config);
        yield* broker.configure([...configurations.values()]);
      });
      const cacheUpdates = yield* Queue.unbounded<{
        values: ReadonlyArray<ConveneProjectConfiguration>;
        replace: boolean;
        reportId?: string;
      }>();
      const heartbeat = yield* ConveneControlHeartbeat.make();
      const persistConfigurations = Stream.fromQueue(cacheUpdates).pipe(
        Stream.runForEach((update) =>
          Effect.gen(function* () {
            yield* configurationCache.record(update.values, update.replace);
            if (update.reportId !== undefined) {
              yield* SubscriptionRef.set(state, {
                phase: "online",
                baseUrl: paired.baseUrl,
                runnerId: paired.runnerId,
                error: null,
              });
              retrySeconds = INITIAL_PLATFORM_RETRY_SECONDS;
              const waiter = pendingReports.get(update.reportId);
              if (waiter) {
                yield* Deferred.succeed(waiter, undefined);
                pendingReports.delete(update.reportId);
              }
            }
          }),
        ),
      );
      let ack: Effect.Success<ReturnType<typeof decodeHelloAck>> | undefined;
      const readControl = Effect.gen(function* () {
        let monitorHeartbeat = false;
        while (true) {
          for (const frame of yield* pull) {
            if (typeof frame !== "string" && !(frame instanceof Uint8Array)) continue;
            const text = typeof frame === "string" ? frame : new TextDecoder().decode(frame);
            const raw = yield* decodeMessageType(text);
            if (raw.TYPE === "PREAUTH_SYNC") {
              if (ack?.CAPABILITIES?.includes(CONVENE_PREAUTH_CAPABILITY))
                direct.preauth.sync(yield* decodePreauthMessage(text), ack.CONNECTION_ID);
              continue;
            }
            if (
              raw.TYPE === "P2P_OFFER" ||
              raw.TYPE === "P2P_CANCEL" ||
              raw.TYPE === "P2P_RENEW" ||
              raw.TYPE === "P2P_CANDIDATES"
            ) {
              if (ack && peer)
                yield* peer(text, ack.CONNECTION_ID).pipe(Effect.provide(webContext));
              continue;
            }
            if (raw.TYPE === "OPEN_DATA_CHANNEL" || raw.TYPE === "CANCEL_DATA_CHANNEL") {
              const decoded = yield* decodeDataControl(text).pipe(Effect.option);
              if (
                Option.isNone(decoded) ||
                ack === undefined ||
                raw.LEASE_ID !== undefined ||
                decoded.value.CONNECTION_ID !== ack.CONNECTION_ID ||
                (decoded.value.DATA_URL !== undefined && ack.SELECTED_PROTOCOL.MINOR < 1)
              ) {
                yield* Effect.logWarning("Convene data control rejected", {
                  code: "INVALID_PARAMS",
                });
                if (
                  typeof raw.REQUEST_ID === "string" &&
                  typeof raw.CONNECTION_ID === "string" &&
                  typeof raw.REPORT_THRESHOLD_MS === "number" &&
                  Number.isFinite(raw.REPORT_THRESHOLD_MS) &&
                  raw.REPORT_THRESHOLD_MS >= 0
                )
                  yield* send({
                    TYPE: "DATA_CHANNEL_RESULT",
                    REQUEST_ID: raw.REQUEST_ID,
                    CONNECTION_ID: raw.CONNECTION_ID,
                    OUTCOME: "failed",
                    STAGE: "token",
                    ELAPSED_MS: 0,
                    ERROR_CODE: "INVALID_PARAMS",
                    TIMINGS_MS: {},
                  });
                continue;
              }
              const control = decoded.value;
              if (control.TYPE === "CANCEL_DATA_CHANNEL") {
                const fiber = dataChannels.get(control.REQUEST_ID);
                if (fiber) yield* Fiber.interrupt(fiber).pipe(Effect.forkScoped);
              } else {
                const receivedAt = yield* Clock.currentTimeNanos;
                const fiber = yield* ConveneDataChannel.open(paired.baseUrl, control, send, {
                  receivedAt,
                  noHeartbeat: ack.SELECTED_PROTOCOL.MINOR >= 4,
                }).pipe(
                  Effect.provide(webContext),
                  Effect.scoped,
                  Effect.tapError((error) =>
                    Effect.logWarning("Convene native data connection failed", error),
                  ),
                  Effect.ensuring(Effect.sync(() => dataChannels.delete(control.REQUEST_ID))),
                  Effect.forkScoped,
                );
                dataChannels.set(control.REQUEST_ID, fiber);
              }
              continue;
            }
            const message = yield* decodeControlMessage(text);
            if (message.TYPE === "HELLO_REJECT") {
              yield* Effect.logWarning(
                "Convene rejected the integration protocol",
                message.PAYLOAD,
              );
              return yield* new ConveneIntegrationError({
                operation: "connect",
                code: "PROTOCOL_REJECTED",
              });
            }
            if (message.TYPE === "HELLO_ACK" && ack === undefined) {
              ack = yield* decodeHelloAck(message.PAYLOAD);
              selectedMinor = ack.SELECTED_PROTOCOL.MINOR;
              if (ack.CAPABILITIES?.includes(CONVENE_PREAUTH_CAPABILITY)) {
                direct.preauth.begin();
                const secret = yield* platform.installationKey;
                const signer = installationSigner(secret);
                const proof = signer.sign({
                  kind: "register",
                  runner_id: paired.runnerId,
                  environment_id: direct.environmentId,
                  jwk: signer.jwk,
                  iat: Math.floor((yield* Clock.currentTimeMillis) / 1000),
                });
                const registration = yield* platform
                  .request(
                    "execution-runners/preauth/register",
                    { proof },
                    ConvenePreauthRegistration,
                    paired,
                  )
                  .pipe(
                    Effect.tapError((error) =>
                      Effect.sync(() => {
                        if (error.status === 401 || error.status === 403 || error.status === 409)
                          direct.preauth.disable();
                      }),
                    ),
                  );
                if (registration.runner_id !== paired.runnerId)
                  return yield* new ConveneIntegrationError({
                    operation: "connect",
                    code: "PREAUTH_MISMATCH",
                  });
                direct.preauth.register(secret, registration);
              } else direct.preauth.disable();
              if (ack.SELECTED_PROTOCOL.MINOR >= 2) {
                yield* Ref.set(notificationConnection, ack.CONNECTION_ID);
              }
              if (ack.SELECTED_PROTOCOL.MINOR >= 3) {
                yield* SubscriptionRef.set(direct.source, ack.CONNECTION_ID);
              }
              const afterSequence = yield* events.latestApplicationSequence;
              yield* report();
              if (ack.SELECTED_PROTOCOL.MINOR < 4) {
                monitorHeartbeat =
                  ack.SELECTED_PROTOCOL.MINOR >= 2 &&
                  ack.HEARTBEAT_INTERVAL_SECONDS === CONTROL_HEARTBEAT_SECONDS;
                if (monitorHeartbeat) yield* heartbeat.start;
                yield* sendMessage("HEARTBEAT", {}).pipe(
                  Effect.repeat(Schedule.spaced(`${ack.HEARTBEAT_INTERVAL_SECONDS} seconds`)),
                  Effect.forkScoped,
                );
              }
              // External Git worktree edits and directory loss/recovery have no
              // project event. Keep local discovery without uploading an unchanged catalog.
              yield* report().pipe(
                Effect.repeat(Schedule.spaced("15 seconds")),
                Effect.delay("15 seconds"),
                Effect.forkScoped,
              );
              yield* events.streamApplicationEvents({ afterSequence }).pipe(
                Stream.filter(
                  (event) => "aggregateKind" in event && event.aggregateKind === "project",
                ),
                Stream.runForEach(() => report()),
                Effect.forkScoped,
              );
              yield* workspaces.changes.pipe(
                Stream.runForEach(() => report()),
                Effect.forkScoped,
              );
              yield* Stream.fromQueue(requests).pipe(
                Stream.runForEach((waiter) =>
                  Effect.gen(function* () {
                    const id = yield* crypto.uuidV4();
                    pendingReports.set(id, waiter);
                    yield* report(id).pipe(
                      Effect.catch((cause) =>
                        Effect.gen(function* () {
                          yield* Deferred.fail(
                            waiter,
                            new ConveneIntegrationError({
                              operation: "refresh",
                              code: "REPORT_FAILED",
                              cause,
                            }),
                          );
                          pendingReports.delete(id);
                        }),
                      ),
                    );
                  }),
                ),
                Effect.forkScoped,
              );
            } else if (message.TYPE === "HEARTBEAT_ACK" && monitorHeartbeat) {
              yield* heartbeat.acknowledge;
            } else if (message.TYPE === "TARGETS_REPORT_ACK") {
              const ack = yield* decodeReportAck(message.PAYLOAD);
              yield* applyConfigurations(ack.CONFIGURATIONS, true);
              yield* Queue.offer(cacheUpdates, {
                values: ack.CONFIGURATIONS,
                replace: true,
                reportId: ack.REPORT_ID,
              });
            } else if (message.TYPE === "CONFIGURATION_CHANGED") {
              const changed = yield* decodeConfigurationChanged(message.PAYLOAD);
              yield* applyConfigurations([changed.CONFIGURATION], false);
              yield* Queue.offer(cacheUpdates, {
                values: [changed.CONFIGURATION],
                replace: false,
              });
            }
          }
        }
      });
      // Cache writes and cancelled HTTP finalizers must not hold up OPEN_DATA_CHANNEL.
      yield* Effect.raceAllFirst([
        readControl.pipe(
          Effect.ensuring(
            Ref.set(notificationConnection, null).pipe(
              Effect.andThen(SubscriptionRef.set(direct.source, null)),
            ),
          ),
        ),
        persistConfigurations,
        heartbeat.watch,
        Deferred.await(direct.terminated).pipe(Effect.andThen(requireActivePairing)),
      ]);
    }),
  ).pipe(
    Effect.tapError((error) =>
      ConveneRelayControl.closeCode(error) === 4009 &&
      (selectedMinor === undefined || selectedMinor >= 3)
        ? relay.stopReplaced(direct)
        : Effect.void,
    ),
  );
  while (!direct.stopped) {
    if ((yield* Effect.result(connect))._tag === "Success") return;
    yield* SubscriptionRef.set(state, {
      phase: "offline",
      baseUrl: paired.baseUrl,
      runnerId: paired.runnerId,
      error: "Connection unavailable. Check the platform and reconnect.",
    });
    if (direct.stopped) break;
    const delaySeconds = retrySeconds;
    retrySeconds = Math.min(retrySeconds * 2, 30);
    yield* Deferred.await(direct.terminated).pipe(Effect.timeoutOption(`${delaySeconds} seconds`));
  }
  return yield* Effect.never;
});

export const readConvenePlatformUrls = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const server = yield* ServerConfig.ServerConfig;
  // A configured distribution owns its presets; stale QA files must not hide them.
  // Generic development builds can still supply their environment-local configuration.
  if (server.convenePlatformUrls?.length) return server.convenePlatformUrls;
  const filename = path.join(server.stateDir, "convene-platforms.json");
  return (yield* fs.exists(filename))
    ? yield* fs.readFileString(filename).pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(Schema.String))),
        ),
        Effect.catch(() =>
          Effect.logWarning(
            "Could not read Convene platform presets; custom addresses remain available.",
          ).pipe(Effect.as([])),
        ),
      )
    : (server.convenePlatformUrls ?? []);
});

const make = Effect.gen(function* () {
  const platformUrls = yield* readConvenePlatformUrls;
  const withPresets = (value: ConnectionState): ConveneStatus => ({ ...value, platformUrls });
  const platform = yield* ConvenePlatform.ConvenePlatform;
  const state = yield* SubscriptionRef.make<ConnectionState>({
    phase: "unpaired",
    baseUrl: null,
    runnerId: null,
    error: null,
  });
  const desktop = yield* DesktopTelemetryReceiver.DesktopTelemetryReceiver;
  yield* SubscriptionRef.changes(state).pipe(
    Stream.map((connection) => connection.baseUrl),
    Stream.changes,
    Stream.runForEach((baseUrl) =>
      desktop.setConveneUpdateSource(baseUrl).pipe(
        Effect.catchTags({
          DesktopTelemetryControlFailed: () =>
            Effect.logWarning("Could not report the Convene update source to the desktop."),
          DesktopTelemetryControlStalled: () =>
            Effect.logWarning("Could not report the Convene update source to the desktop."),
        }),
      ),
    ),
    Effect.forkScoped,
  );
  const requests = yield* Queue.unbounded<ReportWaiter>();
  const changes = yield* PubSub.subscribe(platform.changes);
  const relay = yield* ConveneRelayControl.make();
  yield* Effect.gen(function* () {
    let manual = false;
    while (true) {
      manual =
        (yield* Effect.raceFirst(
          Effect.scoped(start(state, requests, relay, manual)),
          PubSub.take(changes),
        )) === "manual";
      for (const waiter of yield* Queue.clear(requests)) {
        yield* Deferred.fail(
          waiter,
          new ConveneIntegrationError({ operation: "refresh", code: "DISCONNECTED" }),
        );
      }
    }
  }).pipe(Effect.forkScoped);
  const synchronize = Effect.fn("ConveneConnection.synchronize")(function* () {
    if ((yield* SubscriptionRef.get(state)).phase !== "online")
      return yield* new ConveneIntegrationError({ operation: "refresh", code: "OFFLINE" });
    const waiter = yield* Deferred.make<void, ConveneIntegrationError>();
    yield* Queue.offer(requests, waiter);
    yield* Deferred.await(waiter);
  });
  const broker = yield* ConveneMcp.ConveneMcp;
  const cache = yield* ConveneConfiguration.ConveneConfiguration;
  yield* broker.setSynchronizer(
    Effect.gen(function* () {
      if ((yield* SubscriptionRef.get(state)).phase === "online") yield* synchronize();
    }),
    (projectId) => cache.cachedMcpEnabled(projectId),
    synchronize(),
  );
  yield* Effect.addFinalizer(() => broker.setSynchronizer(null));
  return ConveneConnection.of({
    status: SubscriptionRef.get(state).pipe(Effect.map(withPresets)),
    changes: SubscriptionRef.changes(state).pipe(Stream.map(withPresets)),
    synchronize: synchronize(),
  });
});

export const layer = Layer.effect(ConveneConnection, make);
