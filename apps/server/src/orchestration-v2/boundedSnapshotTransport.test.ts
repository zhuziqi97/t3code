import { assert, describe, it } from "@effect/vitest";
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import {
  AuthSessionId,
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ProviderSessionId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION,
} from "@t3tools/contracts/environment";
import {
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
  EnvironmentHttpApi,
} from "@t3tools/contracts/environmentHttp";
import {
  OrchestrationV2ThreadBoundedSnapshot,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadStreamItem,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { boundedSnapshotProjection } from "@t3tools/shared/orchestrationV2BoundedSnapshot";
import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Etag from "effect/http/Etag";
import * as HttpRouter from "effect/http/HttpRouter";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import { subscribeOrchestrationV2Thread } from "../ws.ts";
import * as OrchestrationHttp from "./http.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";

const decodeBounded = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.toCodecJson(OrchestrationV2ThreadBoundedSnapshot)),
);
const decodeHistoryPage = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.toCodecJson(OrchestrationV2ThreadHistoryPage)),
);
const decodeStreamItem = Schema.decodeUnknownSync(
  Schema.toCodecJson(OrchestrationV2ThreadStreamItem),
);
const encodeStreamItem = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2ThreadStreamItem));

const provider = ProviderInstanceId.make("codex");
const modelSelection = { instanceId: provider, model: "gpt-5.4" };
const projectId = ProjectId.make("project:compact-transport");
const PARENT = ThreadId.make("thread:compact-transport:parent");
const FORK = ThreadId.make("thread:compact-transport:fork");
const LONG = ThreadId.make("thread:compact-transport:long");
const CHILD = ThreadId.make(
  "thread:delegated-task:command%3Amcp%3Aquestion-regression%3Adelegate-task%3Aresumed",
);
const BODIES = ThreadId.make("thread:compact-transport:bodies");
const parentRun = RunId.make("run:compact-transport:parent");
const longRun = RunId.make("run:compact-transport:long");
const bodiesRun = RunId.make("run:compact-transport:bodies");

const databaseLayer = SqlitePersistence.layerMemory;
const baseRuntime = ProviderReplayHarness.layerWithRegistry(
  { name: "bounded-snapshot-transport" },
  ProviderAdapterRegistry.layerFromAdapters([]),
  { databaseLayer, runEffectWorker: false },
);
const management = Layer.effect(
  ThreadManagementService.ThreadManagementService,
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    return ThreadManagementService.ThreadManagementService.of({
      ...threads,
      ensureLegacyTranscript: () => Effect.void,
      streamStoredEventsFrom: (input) =>
        input?.threadId === BODIES ? Stream.fromIterable(bodiesLiveTail()) : Stream.empty,
    });
  }),
).pipe(Layer.provide(baseRuntime));

const noopEnrichment = {
  repositoryIdentity: null,
  faviconPath: null,
  repositoryIdentityResolved: false,
};
const layerNoopProjectEnrichment = Layer.effect(
  ProjectEnrichmentService.ProjectEnrichmentService,
  Effect.gen(function* () {
    const changes = yield* PubSub.unbounded<ProjectEnrichmentService.ProjectEnrichmentChange>();
    return ProjectEnrichmentService.ProjectEnrichmentService.of({
      peek: () => Effect.succeed(noopEnrichment),
      request: () => Effect.void,
      getAvailable: () => Effect.succeed(noopEnrichment),
      readRepositoryIdentity: () => Effect.succeed(null),
      invalidate: () => Effect.void,
      refreshRepositoryIdentity: () => Effect.void,
      subscribeChanges: PubSub.subscribe(changes),
    });
  }),
);

class OrchestrationApi extends HttpApi.make("environment").add(
  EnvironmentHttpApi.groups.orchestration,
) {}
const auth = Layer.succeed(EnvironmentAuthenticatedAuth, (effect) =>
  effect.pipe(
    Effect.provideService(EnvironmentAuthenticatedPrincipal, {
      sessionId: AuthSessionId.make("compact-transport"),
      subject: "compact-transport",
      method: "browser-session-cookie",
      scopes: new Set([AuthOrchestrationReadScope]),
    }),
  ),
);

function threadCreated(id: ThreadId, at: DateTime.Utc, forkOf?: RunId): OrchestrationV2DomainEvent {
  return {
    id: EventId.make(`event:${id}:created`),
    type: "thread.created",
    threadId: id,
    occurredAt: at,
    payload: {
      createdBy: "user",
      creationSource: "web",
      id,
      projectId,
      title: String(id),
      providerInstanceId: provider,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage:
        forkOf === undefined
          ? { parentThreadId: null, relationshipToParent: null, rootThreadId: id }
          : { parentThreadId: PARENT, relationshipToParent: "fork", rootThreadId: PARENT },
      forkedFrom: forkOf === undefined ? null : { type: "run", threadId: PARENT, runId: forkOf },
      createdAt: at,
      updatedAt: at,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
  };
}

function runCreated(
  threadId: ThreadId,
  runId: RunId,
  at: DateTime.Utc,
): OrchestrationV2DomainEvent {
  const rootNodeId = NodeId.make(`node:${runId}`);
  return {
    id: EventId.make(`event:${runId}:created`),
    type: "run.created",
    threadId,
    runId,
    nodeId: rootNodeId,
    driver: ProviderDriverKind.make("codex"),
    occurredAt: at,
    payload: {
      id: runId,
      threadId,
      ordinal: 1,
      providerInstanceId: provider,
      modelSelection,
      providerThreadId: null,
      userMessageId: MessageId.make(`message:${runId}`),
      rootNodeId,
      activeAttemptId: null,
      status: "completed",
      requestedAt: at,
      startedAt: at,
      completedAt: at,
      checkpointId: null,
      contextHandoffId: null,
    },
  };
}

function itemUpdated(
  threadId: ThreadId,
  runId: RunId | null,
  key: string,
  ordinal: number,
  at: DateTime.Utc,
  type:
    | "command_execution"
    | "run_interrupt_request"
    | "run_interrupt_result" = "command_execution",
): OrchestrationV2DomainEvent {
  const base = {
    id: TurnItemId.make(`turn-item:${threadId}:${key}`),
    threadId,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed" as const,
    title: key,
    startedAt: at,
    completedAt: at,
    updatedAt: at,
  };
  const payload: OrchestrationV2TurnItem =
    type === "command_execution"
      ? { ...base, type, input: `echo ${key}`, output: `output ${key}`, exitCode: 0 }
      : { ...base, type, message: key };
  return {
    id: EventId.make(`event:${threadId}:${key}`),
    type: "turn-item.updated",
    threadId,
    ...(runId === null ? {} : { runId }),
    occurredAt: at,
    payload,
  };
}

// A conversation turn whose records (message, checkpoint, subagent) repeat in its turn items.
function bodiesEvents(at: DateTime.Utc): OrchestrationV2DomainEvent[] {
  const event = (key: string, rest: Pick<OrchestrationV2DomainEvent, "type" | "payload">) =>
    ({
      id: EventId.make(`event:${BODIES}:${key}`),
      threadId: BODIES,
      runId: bodiesRun,
      occurredAt: at,
      ...rest,
    }) as OrchestrationV2DomainEvent;
  const item = (key: string, ordinal: number, fields: object) =>
    event(`${key}-item`, {
      type: "turn-item.updated",
      payload: {
        id: TurnItemId.make(`turn-item:${BODIES}:${key}`),
        threadId: BODIES,
        runId: bodiesRun,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal,
        status: "completed",
        title: null,
        startedAt: at,
        completedAt: at,
        updatedAt: at,
        ...fields,
      } as OrchestrationV2TurnItem,
    });
  const message = (key: string, role: "user" | "assistant", text: string) =>
    event(`${key}-message`, {
      type: "message.updated",
      payload: {
        id: MessageId.make(`message:${key === "prompt" ? bodiesRun : `${BODIES}:${key}`}`),
        threadId: BODIES,
        runId: bodiesRun,
        nodeId: null,
        role,
        text,
        attachments: [],
        streaming: false,
        createdBy: role === "user" ? "user" : "agent",
        creationSource: role === "user" ? "web" : "provider",
        createdAt: at,
        updatedAt: at,
      },
    });
  const files = [{ path: "src/index.ts", kind: "modified", additions: 4, deletions: 2 }];
  return [
    threadCreated(BODIES, at),
    runCreated(BODIES, bodiesRun, at),
    message("prompt", "user", "Please fix the build."),
    item("prompt", 1, {
      type: "user_message",
      messageId: MessageId.make(`message:${bodiesRun}`),
      inputIntent: "turn_start",
      text: "Please fix the build.",
      attachments: [],
      createdBy: "user",
      creationSource: "web",
    }),
    event("task-record", { type: "subagent.updated", payload: bodiesSubagent(at) }),
    item("task", 2, {
      type: "subagent",
      subagentId: bodiesSubagent(at).id,
      origin: "app_owned",
      driver: "codex",
      providerInstanceId: provider,
      childThreadId: null,
      prompt: bodiesSubagent(at).prompt,
      result: bodiesSubagent(at).result,
    }),
    message("reply", "assistant", "Fixed the import."),
    item("reply", 3, {
      type: "assistant_message",
      messageId: MessageId.make(`message:${BODIES}:reply`),
      text: "Fixed the import.",
      streaming: false,
    }),
    event("checkpoint-record", {
      type: "checkpoint.captured",
      payload: {
        id: CheckpointId.make(`checkpoint:${BODIES}`),
        threadId: BODIES,
        scopeId: CheckpointScopeId.make(`scope:${BODIES}`),
        runId: bodiesRun,
        nodeId: NodeId.make(`node:${bodiesRun}`),
        parentCheckpointId: null,
        ordinalWithinScope: 1,
        appRunOrdinal: 1,
        ref: CheckpointRef.make(`refs/t3/${BODIES}`),
        status: "ready",
        files,
        capturedAt: at,
      },
    }),
    item("checkpoint", 4, {
      type: "checkpoint",
      checkpointId: CheckpointId.make(`checkpoint:${BODIES}`),
      scopeId: CheckpointScopeId.make(`scope:${BODIES}`),
      files,
    }),
  ];
}

function bodiesSubagent(at: DateTime.Utc): OrchestrationV2Subagent {
  return {
    id: NodeId.make(`node:${BODIES}:task`),
    threadId: BODIES,
    runId: bodiesRun,
    parentNodeId: NodeId.make(`node:${bodiesRun}`),
    origin: "app_owned",
    createdBy: "agent",
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: provider,
    providerThreadId: null,
    childThreadId: null,
    nativeTaskRef: null,
    prompt: "Find the failing import.",
    title: null,
    model: null,
    status: "completed",
    result: "It was src/index.ts.",
    startedAt: at,
    completedAt: at,
    updatedAt: at,
  };
}

// Live after the snapshot: a reply pair, then a subagent update that repeats its prompt.
function bodiesLiveTail(): OrchestrationV2StoredEvent[] {
  const at = DateTime.makeUnsafe("2026-10-01T00:00:00.000Z");
  const [reply, replyItem] = bodiesEvents(at).filter((event) =>
    String(event.id).includes(":reply-"),
  );
  return [
    reply!,
    replyItem!,
    {
      id: EventId.make(`event:${BODIES}:task-progress`),
      type: "subagent.updated",
      threadId: BODIES,
      runId: bodiesRun,
      occurredAt: at,
      payload: { ...bodiesSubagent(at), progress: "Checked the build." },
    } as OrchestrationV2DomainEvent,
  ].map((event, index) => ({ sequence: 1_000 + index, commandId: null, event }));
}

const seed = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const at = yield* DateTime.now;
  const events: OrchestrationV2DomainEvent[] = [
    threadCreated(PARENT, at),
    runCreated(PARENT, parentRun, at),
    ...[1, 2, 3].map((n) => itemUpdated(PARENT, parentRun, `parent-${n}`, n, at)),
    threadCreated(FORK, at, parentRun),
    ...[1, 2, 3, 4].map((n) => itemUpdated(FORK, null, `fork-${n}`, n, at)),
    threadCreated(LONG, at),
    runCreated(LONG, longRun, at),
    itemUpdated(LONG, longRun, "request", 1, at, "run_interrupt_request"),
    ...Array.from({ length: 90 }, (_, index) =>
      itemUpdated(LONG, longRun, `tool-${index}`, index + 2, at),
    ),
    itemUpdated(LONG, longRun, "result", 92, at, "run_interrupt_result"),
    ...bodiesEvents(at),
  ];
  for (const event of events) yield* projections.apply(event);
});

const seedQuestions = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const at = yield* DateTime.now;
  yield* projections.apply(threadCreated(CHILD, at));
  const failed = runCreated(CHILD, RunId.make("run:question:failed-start"), at);
  if (failed.type !== "run.created") throw new Error("Expected run");
  yield* projections.apply({
    ...failed,
    payload: { ...failed.payload, status: "failed", startedAt: null },
  });
  const cancelled = runCreated(CHILD, RunId.make("run:question:cancelled"), at);
  const resumed = runCreated(CHILD, RunId.make("run:question:resumed"), at);
  if (cancelled.type !== "run.created" || resumed.type !== "run.created")
    throw new Error("Expected run");
  yield* projections.apply({
    ...cancelled,
    payload: { ...cancelled.payload, ordinal: 2, status: "running", completedAt: null },
  });
  for (const [index, capability] of ["message", "live"].entries()) {
    const requestId = RuntimeRequestId.make(`request:question:${capability}`);
    const nodeId = NodeId.make(`node:question:${capability}`);
    if (capability === "live") {
      yield* projections.apply({
        id: EventId.make("event:question:cancelled"),
        type: "run.updated",
        threadId: CHILD,
        runId: cancelled.payload.id,
        occurredAt: at,
        payload: { ...cancelled.payload, ordinal: 2, status: "cancelled" },
      });
      yield* projections.apply({
        ...resumed,
        payload: { ...resumed.payload, ordinal: 3, status: "running", completedAt: null },
      });
    }
    const questionRunId = capability === "message" ? cancelled.payload.id : resumed.payload.id;
    const item = itemUpdated(CHILD, questionRunId, capability, index + 1, at);
    if (item.type !== "turn-item.updated" || item.payload.type !== "command_execution") {
      throw new Error("Expected command item");
    }
    yield* projections.apply({
      ...item,
      payload: {
        ...item.payload,
        type: "user_input_request",
        nodeId,
        requestId,
        status: "waiting",
        completedAt: null,
        ...(capability === "message" ? { responseMode: "message" } : {}),
        questions: [
          { id: "0", header: "Probe", question: `Read the ${capability} question`, options: [] },
        ],
      },
    });
    yield* projections.apply({
      id: EventId.make(`event:question:${capability}`),
      type: "runtime-request.updated",
      threadId: CHILD,
      runId: questionRunId,
      nodeId,
      occurredAt: at,
      payload: {
        id: requestId,
        nodeId,
        kind: "user_input",
        status: "pending",
        providerTurnId: null,
        nativeRequestRef: null,
        responseCapability:
          capability === "live"
            ? { type: "live", providerSessionId: ProviderSessionId.make("session:question") }
            : { type: "message" },
        createdAt: at,
        resolvedAt: null,
      },
    });
  }
  for (let index = 0; index < 90; index += 1) {
    yield* projections.apply(
      itemUpdated(CHILD, resumed.payload.id, `tool-${index}`, index + 3, at),
    );
  }
});

const TestLayer = Layer.mergeAll(
  databaseLayer,
  baseRuntime,
  management,
  Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
    getEnvironmentId: Effect.succeed(EnvironmentId.make("compact-transport")),
  }),
  Layer.effectDiscard(seed).pipe(Layer.provide(baseRuntime)),
  OrchestrationEventStore.layer.pipe(Layer.provide(databaseLayer)),
  ProjectStore.layer.pipe(Layer.provide(databaseLayer)),
  layerNoopProjectEnrichment,
);

const withHttp = <A>(use: (get: (path: string) => Promise<Response>) => Promise<A>) =>
  Effect.gen(function* () {
    const context = yield* Effect.context<Layer.Success<typeof TestLayer>>();
    const appLayer = HttpApiBuilder.layer(OrchestrationApi).pipe(
      Layer.provide(OrchestrationHttp.layer),
      Layer.provide(auth),
      Layer.provide(Layer.succeedContext(context)),
      Layer.provide(NodeHttpPlatform.layer),
      Layer.provide(Etag.layerWeak),
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layerDigest)),
    );
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => HttpRouter.toWebHandler(appLayer, { disableLogger: true })),
      ({ handler }) =>
        Effect.promise(() =>
          use((path) =>
            handler(
              new Request(`http://environment.test${path}`, {
                headers: {
                  [ORCHESTRATION_PROTOCOL_HEADER]: String(ORCHESTRATION_PROTOCOL_VERSION),
                },
              }),
            ),
          ),
        ),
      ({ dispose }) => Effect.promise(() => dispose()),
    );
  });

const firstSnapshot = (input: Parameters<typeof subscribeOrchestrationV2Thread>[0]) =>
  subscribeOrchestrationV2Thread(input).pipe(
    Effect.flatMap((stream) => Stream.runHead(stream)),
    Effect.map((head) => {
      if (head._tag !== "Some" || head.value.kind !== "snapshot") throw new Error("No snapshot");
      const decoded = decodeStreamItem(JSON.parse(JSON.stringify(encodeStreamItem(head.value))));
      if (decoded.kind !== "snapshot") throw new Error("No snapshot");
      return { raw: head.value, decoded };
    }),
  );

function itemIds(projection: OrchestrationV2ThreadProjection): string[] {
  return projection.turnItems.map((item) => String(item.id));
}

it.layer(TestLayer)("compact bounded snapshot transport", (it) => {
  it.effect("keeps pending questions visible across child cancellation and resume", () =>
    Effect.gen(function* () {
      yield* seedQuestions;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const window = yield* projections.getThreadSnapshotWindow(CHILD, { rowLimit: 77 });
      const assertQuestions = (
        projection: OrchestrationV2ThreadProjection,
        visibleRequestIds: ReadonlyArray<string> = [
          "request:question:message",
          "request:question:live",
        ],
      ) => {
        assert.strictEqual(projection.thread.id, CHILD);
        assert.strictEqual(projection.runs.at(-1)?.id, RunId.make("run:question:resumed"));
        assert.strictEqual(projection.runs.at(-1)?.status, "running");
        assert.lengthOf(projection.runtimeRequests, 2);
        assert.deepStrictEqual(
          projection.turnItems.flatMap((item) =>
            item.type === "user_input_request"
              ? item.questions.map((question) => question.question)
              : [],
          ),
          ["Read the message question", "Read the live question"],
        );
        assert.deepStrictEqual(
          projection.turnItems
            .filter((item) => item.type === "user_input_request")
            .map((item) => [item.requestId, item.nodeId, item.runId, item.responseMode ?? "live"]),
          [
            [
              "request:question:message",
              "node:question:message",
              "run:question:cancelled",
              "message",
            ],
            ["request:question:live", "node:question:live", "run:question:resumed", "live"],
          ],
        );
        assert.deepStrictEqual(
          projection.visibleTurnItems.flatMap((row) =>
            row.item.type === "user_input_request" ? [row.item.requestId] : [],
          ),
          visibleRequestIds,
        );
        assert.deepStrictEqual(
          projection.runtimeRequests
            .map(
              (request) =>
                [
                  String(request.id),
                  request.nodeId,
                  request.status,
                  request.responseCapability,
                ] as const,
            )
            .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
          [
            [
              "request:question:live",
              NodeId.make("node:question:live"),
              "pending",
              { type: "live", providerSessionId: ProviderSessionId.make("session:question") },
            ],
            [
              "request:question:message",
              NodeId.make("node:question:message"),
              "pending",
              { type: "message" },
            ],
          ],
        );
      };
      const fullProjection = yield* projections.getThreadProjection(CHILD);
      assertQuestions(fullProjection);
      assert.strictEqual(
        fullProjection.runs.find((run) => run.id === "run:question:cancelled")?.status,
        "cancelled",
      );
      assertQuestions(window.projection, []);
      assert.deepStrictEqual(
        window.projection.visibleTurnItems.map((row) => row.sourceItemId),
        fullProjection.visibleTurnItems.slice(-77).map((row) => row.sourceItemId),
      );
      assert.lengthOf(window.projection.turnItems, window.projection.visibleTurnItems.length + 2);
      yield* withHttp(async (get) => {
        const response = await get(
          `/api/orchestration/threads/${encodeURIComponent(CHILD)}/bounded?compactTurnItems=1`,
        );
        assert.strictEqual(response.status, 200);
        assertQuestions(boundedSnapshotProjection(decodeBounded(await response.text())), []);
      });
      const socket = yield* firstSnapshot({
        threadId: CHILD,
        acceptBoundedSnapshot: true,
        acceptCompactTurnItems: true,
      });
      assertQuestions(boundedSnapshotProjection(socket.decoded), []);
      for (const request of window.projection.runtimeRequests) {
        yield* projections.apply({
          id: EventId.make(`event:${request.id}:answered`),
          type: "runtime-request.updated",
          threadId: CHILD,
          nodeId: request.nodeId,
          occurredAt: request.createdAt,
          payload: {
            ...request,
            status: "resolved",
            resolvedAt: request.createdAt,
            answers: { "0": "Done" },
          },
        });
      }
      const full = yield* projections.getThreadProjection(CHILD);
      assert.strictEqual(
        full.runs.find((run) => run.id === "run:question:cancelled")?.status,
        "cancelled",
      );
      assert.strictEqual(full.runs.at(-1)?.status, "running");
      assert.lengthOf(
        full.turnItems.filter((item) => item.type === "user_input_request"),
        2,
      );
      assert.lengthOf(full.runtimeRequests, 2);
      assert.deepStrictEqual(
        full.runtimeRequests.find((request) => request.id === "request:question:message")
          ?.responseCapability,
        { type: "message" },
      );
      for (const request of full.runtimeRequests) {
        assert.strictEqual(request.status, "resolved");
        assert.deepStrictEqual(request.answers, { "0": "Done" });
      }
      const assertAnswered = (projection: OrchestrationV2ThreadProjection) => {
        assert.isFalse(projection.turnItems.some((item) => item.type === "user_input_request"));
        assert.isFalse(
          projection.visibleTurnItems.some((row) => row.item.type === "user_input_request"),
        );
        assert.deepStrictEqual(projection.runtimeRequests, []);
      };
      const answered = yield* projections.getThreadSnapshotWindow(CHILD, { rowLimit: 77 });
      assertAnswered(answered.projection);
      yield* withHttp(async (get) => {
        const response = await get(
          `/api/orchestration/threads/${encodeURIComponent(CHILD)}/bounded?compactTurnItems=1`,
        );
        assert.strictEqual(response.status, 200);
        assertAnswered(boundedSnapshotProjection(decodeBounded(await response.text())));
      });
      const answeredSocket = yield* firstSnapshot({
        threadId: CHILD,
        acceptBoundedSnapshot: true,
        acceptCompactTurnItems: true,
      });
      assertAnswered(boundedSnapshotProjection(answeredSocket.decoded));
    }),
  );

  describe.each([
    ["fork", FORK],
    ["long run with a retained interrupt request", LONG],
  ])("%s", (_, threadId) => {
    it.effect("HTTP: legacy, ignored and opted-in requests restore to the same snapshot", () =>
      withHttp(async (get) => {
        const base = `/api/orchestration/threads/${encodeURIComponent(threadId)}/bounded`;
        const legacyBody = await (await get(base)).text();
        const ignoredBody = await (await get(`${base}?compactTurnItems=yes&unknown=1`)).text();
        const compactResponse = await get(`${base}?compactTurnItems=1`);
        assert.strictEqual(compactResponse.status, 200);
        const compactBody = await compactResponse.text();

        assert.notInclude(legacyBody, "turnItemsOmitLocalVisible");
        assert.strictEqual(ignoredBody, legacyBody);
        assert.isBelow(compactBody.length, legacyBody.length);

        const legacy = decodeBounded(legacyBody);
        const compact = decodeBounded(compactBody);
        assert.isTrue(compact.turnItemsOmitLocalVisible);
        const { turnItemsOmitLocalVisible: _marker, projection: _p, ...compactRest } = compact;
        const { projection: _legacyProjection, ...legacyRest } = legacy;
        assert.deepStrictEqual(compactRest, legacyRest);
        assert.deepStrictEqual(boundedSnapshotProjection(compact), legacy.projection);
        return { legacy, compact };
      }).pipe(
        Effect.tap(({ legacy }) =>
          Effect.sync(() => {
            if (threadId === FORK) {
              const visibility = legacy.projection.visibleTurnItems.map((row) => row.visibility);
              assert.deepStrictEqual(visibility, [
                "inherited",
                "inherited",
                "inherited",
                "synthetic",
                "local",
                "local",
                "local",
                "local",
              ]);
            } else {
              const ids = itemIds(legacy.projection);
              assert.isTrue(legacy.hasMoreHistory);
              assert.strictEqual(ids.at(-1), `turn-item:${LONG}:request`);
              assert.isFalse(
                legacy.projection.visibleTurnItems.some((row) => row.sourceItemId === ids.at(-1)),
              );
            }
          }),
        ),
      ),
    );

    it.effect("HTTP: the ID table is opt-in and decodes to the same snapshot", () =>
      withHttp(async (get) => {
        const base = `/api/orchestration/threads/${encodeURIComponent(threadId)}/bounded?compactTurnItems=1`;
        const plainBody = await (await get(base)).text();
        const tableBody = await (await get(`${base}&compactIds=1`)).text();
        const wire = JSON.parse(tableBody);

        assert.notProperty(JSON.parse(plainBody), "ids");
        assert.isArray(wire.ids);
        assert.isNumber(wire.projection.visibleTurnItems[0].item.id);
        assert.isNumber(wire.projection.thread.id);
        assert.isBelow(tableBody.length, plainBody.length);
        const decoded = decodeBounded(tableBody);
        assert.deepStrictEqual(decoded, decodeBounded(plainBody));

        // Only the long thread has older history to page.
        if (threadId !== LONG) return;
        assert.isNotNull(decoded.historyCursor);
        const history = `/api/orchestration/threads/${encodeURIComponent(threadId)}/history?cursor=${encodeURIComponent(decoded.historyCursor ?? "")}`;
        const plainPage = await (await get(history)).text();
        const tablePage = await (await get(`${history}&compactIds=1`)).text();
        assert.isArray(JSON.parse(tablePage).ids);
        const page = decodeHistoryPage(tablePage);
        assert.isAbove(page.items.length, 0);
        assert.deepStrictEqual(page, decodeHistoryPage(plainPage));
      }),
    );

    it.effect("WS: the ID table is opt-in and decodes to the same snapshot", () =>
      Effect.gen(function* () {
        const input = { threadId, acceptBoundedSnapshot: true, acceptCompactTurnItems: true };
        const plain = yield* firstSnapshot(input);
        const table = yield* firstSnapshot({ ...input, acceptCompactIds: true });

        assert.notProperty(encodeStreamItem(plain.raw), "ids");
        assert.property(encodeStreamItem(table.raw), "ids");
        assert.deepStrictEqual(table.decoded, plain.decoded);
      }),
    );

    it.effect("WS: bounded snapshots stay unchanged unless the client opts in", () =>
      Effect.gen(function* () {
        const legacy = yield* firstSnapshot({ threadId, acceptBoundedSnapshot: true });
        const compact = yield* firstSnapshot({
          threadId,
          acceptBoundedSnapshot: true,
          acceptCompactTurnItems: true,
        });
        const full = yield* firstSnapshot({ threadId, acceptCompactTurnItems: true });

        assert.isUndefined(legacy.decoded.turnItemsOmitLocalVisible);
        assert.isUndefined(full.decoded.turnItemsOmitLocalVisible);
        assert.isUndefined(full.decoded.historyCursor);
        assert.isTrue(compact.decoded.turnItemsOmitLocalVisible);
        assert.isBelow(
          compact.decoded.projection.turnItems.length,
          legacy.decoded.projection.turnItems.length,
        );
        assert.deepStrictEqual(
          boundedSnapshotProjection(compact.decoded),
          legacy.decoded.projection,
        );
        assert.deepStrictEqual(
          {
            ...compact.decoded,
            projection: legacy.decoded.projection,
            turnItemsOmitLocalVisible: undefined,
          },
          { ...legacy.decoded, turnItemsOmitLocalVisible: undefined },
        );
      }),
    );
  });

  describe("deduped bodies", () => {
    const markers = ["textOmitted", "filesOmitted", "promptOmitted", "resultOmitted"];

    it.effect(
      "HTTP: opted-in snapshots blank repeated bodies and restore to the same snapshot",
      () =>
        withHttp(async (get) => {
          const base = `/api/orchestration/threads/${encodeURIComponent(BODIES)}/bounded`;
          const compactBody = await (await get(`${base}?compactTurnItems=1`)).text();
          const dedupedBody = await (await get(`${base}?compactTurnItems=1&dedupeBodies=1`)).text();

          for (const marker of markers) {
            assert.notInclude(compactBody, marker);
            assert.include(dedupedBody, marker);
          }
          assert.isBelow(dedupedBody.length, compactBody.length);
          assert.deepStrictEqual(
            boundedSnapshotProjection(decodeBounded(dedupedBody)),
            boundedSnapshotProjection(decodeBounded(compactBody)),
          );
          // The client sends both opt-ins: bodies restore after the ID table resolves.
          const tabledBody = await (
            await get(`${base}?compactTurnItems=1&dedupeBodies=1&compactIds=1`)
          ).text();
          assert.property(JSON.parse(tabledBody), "ids");
          assert.deepStrictEqual(
            boundedSnapshotProjection(decodeBounded(tabledBody)),
            boundedSnapshotProjection(decodeBounded(compactBody)),
          );
        }),
    );

    it.effect(
      "WS: bounded and full snapshots restore, and the live tail sends each body once",
      () =>
        Effect.gen(function* () {
          const subscribe = (
            input: Partial<Parameters<typeof subscribeOrchestrationV2Thread>[0]>,
          ) =>
            subscribeOrchestrationV2Thread({ threadId: BODIES, ...input }).pipe(
              Effect.flatMap(Stream.runCollect),
              Effect.map((items) =>
                Array.from(items, (item) =>
                  decodeStreamItem(JSON.parse(JSON.stringify(encodeStreamItem(item)))),
                ),
              ),
            );
          const bounded = { acceptBoundedSnapshot: true, acceptCompactTurnItems: true };
          for (const mode of [bounded, {}]) {
            const [plainSnapshot, ...plainTail] = yield* subscribe(mode);
            const [dedupedSnapshot, ...dedupedTail] = yield* subscribe({
              ...mode,
              acceptDedupedBodies: true,
            });
            if (plainSnapshot?.kind !== "snapshot" || dedupedSnapshot?.kind !== "snapshot") {
              throw new Error("No snapshot");
            }
            assert.deepStrictEqual(
              boundedSnapshotProjection(dedupedSnapshot),
              boundedSnapshotProjection(plainSnapshot),
            );
            const payloads = (tail: typeof plainTail) =>
              tail.map((item) => (item.kind === "event" ? item.event.payload : null));
            const [reply, replyItem, progress] = payloads(plainTail);
            assert.deepStrictEqual(payloads(dedupedTail), [
              reply,
              { ...replyItem, text: "", textOmitted: true },
              // The snapshot delivered this subagent's record, so its unchanged bodies repeat.
              { ...progress, prompt: "", promptOmitted: true, result: null, resultOmitted: true },
            ]);
          }
        }),
    );
  });
});
