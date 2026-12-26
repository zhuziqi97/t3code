import { resolveChineseMessage } from "../i18n/gtCatalog.test-utils.ts";
import {
  TurnItemId,
  NodeId,
  MessageId,
  ProviderThreadId,
  ProviderSessionId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId, ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import {
  type OrchestrationV2ExecutionNode,
  WORKSPACE_MISSING_ERROR_CODE,
  type OrchestrationV2RunStatus,
  type OrchestrationV2TurnItem,
  type OrchestrationV2RuntimeRequest,
} from "@t3tools/contracts/orchestrationV2";
import { type ServerProvider } from "@t3tools/contracts/server";
import { type ProviderOptionDescriptor } from "@t3tools/contracts/model";

import * as DateTime from "effect/DateTime";
import { createModelCapabilities, createModelSelection } from "@t3tools/shared/model";
import {
  usageLimitBlockedRun,
  usageLimitNoticeResetAt,
} from "@t3tools/shared/orchestrationV2ThreadError";

import { describe, expect, it } from "vite-plus/test";

import { v2Projection } from "./orchestrationV2TestFixtures.ts";

import {
  canResumeThread,
  deriveLatestThreadRun,
  deriveReportedModelSelection,
  deriveProviderSubagentStatus,
  deriveRunlessWorkStartedAt,
  presentPendingBackgroundWork,
  presentProviderGoal,
  providerGoalControls,
  deriveResumableRunId,
  deriveThreadActivityRun,
  deriveThreadRuntime,
  formatModelSelectionEffort,
  formatProviderSubagentStatus,
  formatSubagentEffort,
  isBackgroundWorkStopPending,
  presentRunStop,
  threadRuntimeHasInterruptibleRun,
  applyThreadProviderConfiguration,
  deriveThreadProviderConfiguration,
  formatSelectedEffort,
  deriveThreadPendingBackgroundTasks,
} from "./threadExecution.ts";

const now = DateTime.makeUnsafe("2026-07-28T10:00:00.000Z");

function request(
  id: string,
  status: OrchestrationV2RuntimeRequest["status"],
): OrchestrationV2RuntimeRequest {
  return {
    id: RuntimeRequestId.make(id),
    nodeId: NodeId.make(`node-${id}`),
    providerTurnId: null,
    nativeRequestRef: null,
    kind: "command",
    status,
    responseCapability: { type: "not_resumable", reason: "Session ended." },
    createdAt: now,
    resolvedAt: status === "pending" ? null : now,
  };
}

function run(id: string, ordinal: number, status: OrchestrationV2RunStatus) {
  return {
    id: RunId.make(id),
    threadId: v2Projection.thread.id,
    ordinal,
    providerInstanceId: v2Projection.thread.providerInstanceId,
    modelSelection: v2Projection.thread.modelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make(`message-${id}`),
    rootNodeId: null,
    activeAttemptId: null,
    status,
    requestedAt: now,
    startedAt: status === "queued" ? null : now,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  };
}

describe("thread execution presentation", () => {
  it("derives the current root failure without inheriting errors from children or previous runs", () => {
    const failed = { ...run("limited", 1, "failed"), rootNodeId: NodeId.make("root") };
    const item = {
      id: TurnItemId.make("limit-error"),
      threadId: v2Projection.thread.id,
      runId: failed.id,
      nodeId: failed.rootNodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      type: "error" as const,
      status: "failed" as const,
      title: "Usage limit reached",
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      failure: {
        class: "usage_limit" as const,
        message: "Plan limit reached",
        code: "usageLimitExceeded",
        retryable: null,
      },
    };
    const projection = { ...v2Projection, runs: [failed], turnItems: [item] };
    expect(deriveThreadRuntime(projection)).toMatchObject({
      lastError: "Plan limit reached",
      lastErrorClass: "usage_limit",
      lastErrorSource: "limit-error@2026-07-28T10:00:00.000Z",
    });
    // A retried run fails again through the same item, so only its failure time tells it apart.
    const later = DateTime.makeUnsafe("2026-07-28T10:05:00.000Z");
    const source = (input: Partial<Parameters<typeof deriveThreadRuntime>[0]>) =>
      deriveThreadRuntime({ ...projection, ...input })?.lastErrorSource;
    expect(source({ turnItems: [{ ...item, completedAt: later, updatedAt: later }] })).toBe(
      "limit-error@2026-07-28T10:05:00.000Z",
    );
    expect(source({ turnItems: [{ ...item, updatedAt: later }] })).toBe(
      "limit-error@2026-07-28T10:00:00.000Z",
    );
    const session = (lastError: string) => ({
      id: ProviderSessionId.make("failed-session"),
      driver: ProviderDriverKind.make("pi"),
      providerInstanceId: v2Projection.thread.providerInstanceId,
      status: "error" as const,
      cwd: "/repo",
      model: null,
      capabilities: {} as never,
      createdAt: now,
      updatedAt: later,
      lastError,
    });
    // A session that repeats the failure keeps its source, whatever the session's own updates.
    expect(source({ providerSessions: [session("Plan limit reached")] })).toBe(
      "limit-error@2026-07-28T10:00:00.000Z",
    );
    // Otherwise a session error belongs to the latest ended run, kept while a newer run starts.
    const ended = { ...failed, completedAt: now };
    const starting = [ended, run("next", 2, "starting")];
    expect(source({ runs: [ended], providerSessions: [session("Session failed")] })).toBe(
      "limited@2026-07-28T10:00:00.000Z",
    );
    expect(source({ runs: starting, providerSessions: [session("Session failed")] })).toBe(
      "limited@2026-07-28T10:00:00.000Z",
    );
    expect(source({ runs: starting, providerSessions: [session("Plan limit reached")] })).toBe(
      "limit-error@2026-07-28T10:00:00.000Z",
    );
    expect(deriveResumableRunId(projection, deriveThreadRuntime(projection))).toBe(failed.id);
    expect(
      deriveThreadRuntime({
        ...projection,
        turnItems: [{ ...item, nodeId: NodeId.make("child") }],
      }),
    ).toMatchObject({ lastError: null, lastErrorClass: null });
    expect(
      deriveThreadRuntime({
        ...projection,
        runs: [{ ...failed, rootNodeId: NodeId.make("new-root") }],
      }),
    ).toMatchObject({ lastError: null, lastErrorClass: null });
    expect(
      deriveThreadRuntime({ ...projection, runs: [failed, run("new", 2, "running")] }),
    ).toMatchObject({ status: "running", lastError: null, lastErrorClass: null });
  });

  it.each([
    {
      name: "a provider without native resume",
      nativeResume: false,
      delivered: true,
      resumes: false,
    },
    { name: "an undelivered message", nativeResume: false, delivered: false, resumes: true },
    { name: "a provider with native resume", nativeResume: true, delivered: true, resumes: true },
    {
      name: "a session from an older server",
      nativeResume: undefined,
      delivered: true,
      resumes: true,
    },
  ])("offers to resume an interrupted run on $name", ({ nativeResume, delivered, resumes }) => {
    const providerThreadId = ProviderThreadId.make("stopped-thread");
    const sessionId = ProviderSessionId.make("stopped-session");
    const attemptId = RunAttemptId.make("stopped-attempt");
    const stopped = { ...run("stopped", 1, "interrupted"), providerThreadId };
    const projection = {
      ...v2Projection,
      runs: [stopped],
      attempts: [{ id: attemptId, runId: stopped.id, attemptOrdinal: 1, reason: "initial" }],
      providerTurns: delivered ? [{ runAttemptId: attemptId }] : [],
      providerThreads: [{ id: providerThreadId, providerSessionId: sessionId }],
      providerSessions: [
        { id: sessionId, capabilities: { turns: { supportsNativeResume: nativeResume } } },
      ],
    } as unknown as typeof v2Projection;
    expect(deriveResumableRunId(projection, null)).toBe(resumes ? stopped.id : null);
  });

  it("keeps a subscription limit visible while later messages stay queued", () => {
    const failed = {
      ...run("limited", 1, "failed"),
      rootNodeId: NodeId.make("root"),
      completedAt: now,
    };
    const queued = run("queued", 2, "queued");
    const item = {
      id: TurnItemId.make("limit-error"),
      threadId: v2Projection.thread.id,
      runId: failed.id,
      nodeId: failed.rootNodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      type: "error" as const,
      status: "failed" as const,
      title: "Usage limit reached",
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      failure: {
        class: "usage_limit" as const,
        message: "Plan limit reached",
        code: "usageLimitExceeded",
        retryable: null,
      },
    };
    const projection = { ...v2Projection, runs: [failed, queued], turnItems: [item] };

    expect(deriveLatestThreadRun(projection)?.runId).toBe(failed.id);
    expect(deriveThreadActivityRun(projection)?.runId).toBe(failed.id);
    expect(deriveThreadRuntime(projection)).toMatchObject({
      status: "failed",
      lastError: "Plan limit reached",
      lastErrorClass: "usage_limit",
    });
    expect(deriveResumableRunId(projection, deriveThreadRuntime(projection))).toBe(failed.id);
    const cancelledQueued = {
      ...run("cancelled-queued", 3, "cancelled"),
      startedAt: null,
      completedAt: now,
    };
    expect(
      usageLimitBlockedRun([failed, queued, cancelledQueued], projection.turnItems, null)?.id,
    ).toBe(failed.id);
    expect(
      deriveThreadRuntime({ ...projection, runs: [failed, queued, cancelledQueued] }),
    ).toMatchObject({ status: "failed", lastErrorClass: "usage_limit" });
    const providerError = {
      ...projection,
      turnItems: [{ ...item, failure: { ...item.failure, class: "provider_error" as const } }],
    };
    expect(deriveThreadRuntime(providerError)).toMatchObject({
      status: "queued",
      lastErrorClass: null,
    });
    expect(deriveResumableRunId(providerError, deriveThreadRuntime(providerError))).toBeNull();
    const workspaceMissing = {
      ...projection,
      turnItems: [
        {
          ...item,
          failure: {
            ...item.failure,
            class: "provider_error" as const,
            code: WORKSPACE_MISSING_ERROR_CODE,
          },
        },
      ],
    };
    expect(deriveResumableRunId(workspaceMissing, deriveThreadRuntime(workspaceMissing))).toBe(
      failed.id,
    );
  });

  it("keeps live activity attached to an executing run when a newer run is queued", () => {
    const runningRun = run("run-running", 1, "running");
    const queuedRun = run("run-queued", 2, "queued");
    const projection = { ...v2Projection, runs: [queuedRun, runningRun], updatedAt: now };

    expect(deriveLatestThreadRun(projection)?.runId).toBe(queuedRun.id);
    expect(deriveThreadActivityRun(projection)).toMatchObject({
      runId: runningRun.id,
      status: "running",
    });

    const runtime = deriveThreadRuntime(projection);
    expect(runtime).toMatchObject({
      status: "running",
      activeRunId: runningRun.id,
    });
    expect(threadRuntimeHasInterruptibleRun(runtime)).toBe(true);
  });

  it("marks an open run whose provider turn already ended", () => {
    const attemptId = RunAttemptId.make("attempt-open");
    const openRun = { ...run("run-open", 1, "running"), activeAttemptId: attemptId };
    const providerTurn = (status: "running" | "failed") => ({
      id: ProviderTurnId.make("provider-turn-open"),
      providerThreadId: ProviderThreadId.make("provider-thread-open"),
      nodeId: NodeId.make("node-open"),
      runAttemptId: attemptId,
      nativeTurnRef: null,
      ordinal: 1,
      status,
      startedAt: now,
      completedAt: status === "running" ? null : now,
    });
    const projection = (status: "running" | "failed") => ({
      ...v2Projection,
      runs: [openRun],
      providerTurns: [providerTurn(status)],
      updatedAt: now,
    });

    expect(deriveThreadActivityRun(projection("running"))?.turnEnded).toBeUndefined();
    expect(deriveThreadActivityRun(projection("failed"))).toMatchObject({
      status: "running",
      turnEnded: true,
    });
  });

  it("presents a held queue as the stopped run instead of queued work", () => {
    const interrupted = { ...run("run-interrupted", 1, "interrupted"), completedAt: now };
    const held = { ...run("run-held", 2, "queued"), queueHeld: true };
    const projection = { ...v2Projection, runs: [interrupted, held], updatedAt: now };

    expect(deriveLatestThreadRun(projection)?.runId).toBe(interrupted.id);
    expect(deriveThreadActivityRun(projection)?.runId).toBe(interrupted.id);
    expect(deriveThreadRuntime(projection)).toMatchObject({
      status: "interrupted",
      activeRunId: null,
    });
    expect(deriveResumableRunId(projection, deriveThreadRuntime(projection))).toBe(interrupted.id);

    const resumed = { ...projection, runs: [interrupted, { ...held, queueHeld: false }] };
    expect(deriveThreadRuntime(resumed)).toMatchObject({ status: "queued" });

    const onlyHeld = {
      ...projection,
      runs: [held],
      thread: { ...projection.thread, activeProviderThreadId: null },
    };
    expect(deriveLatestThreadRun(onlyHeld)).toBeNull();
    expect(deriveThreadRuntime(onlyHeld)).toBeNull();
  });

  it.each([
    { name: "no requests", requests: [], runId: "run-stopped", held: false, expected: true },
    {
      name: "a pending request",
      requests: [request("approval", "pending")],
      runId: "run-stopped",
      held: false,
      expected: false,
    },
    {
      name: "only a resolved request",
      requests: [request("approval", "resolved")],
      runId: "run-stopped",
      held: false,
      expected: true,
    },
    {
      name: "a held queue with no run to continue",
      requests: [request("approval", "pending")],
      runId: null,
      held: true,
      expected: true,
    },
  ])("decides whether Resume can start with $name", ({ requests, runId, held, expected }) => {
    expect(
      canResumeThread(
        { runtimeRequests: requests },
        runId === null ? null : RunId.make(runId),
        held,
      ),
    ).toBe(expected);
  });

  it("does not expose a queued-only run as interruptible", () => {
    const queuedRun = run("run-queued", 1, "queued");
    const projection = { ...v2Projection, runs: [queuedRun], updatedAt: now };

    expect(deriveThreadActivityRun(projection)).toMatchObject({
      runId: queuedRun.id,
      status: "queued",
    });

    const runtime = deriveThreadRuntime(projection);
    expect(runtime).toMatchObject({
      status: "queued",
      activeRunId: null,
    });
    expect(threadRuntimeHasInterruptibleRun(runtime)).toBe(false);
  });

  const cancelledAfterResponse = DateTime.makeUnsafe("2026-10-26T03:05:40.000Z");

  function promotedQueueProjection(promotedAt = DateTime.makeUnsafe("2026-10-26T03:04:44.236Z")) {
    const completedAt = DateTime.makeUnsafe("2026-10-26T03:05:36.145Z");
    const completed = { ...run("response", 1, "completed"), completedAt };
    const promoted = {
      ...run("promoted-queue", 2, "cancelled"),
      startedAt: null,
      completedAt: promotedAt,
    };
    const input: Extract<OrchestrationV2TurnItem, { type: "user_message" }> = {
      id: TurnItemId.make("promoted-input"),
      threadId: v2Projection.thread.id,
      runId: completed.id,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 2,
      type: "user_message",
      status: "completed",
      title: null,
      startedAt: promotedAt,
      completedAt: promotedAt,
      updatedAt: promotedAt,
      createdBy: "user",
      creationSource: "web",
      messageId: promoted.userMessageId,
      inputIntent: "promoted_queued_to_steer",
      text: "t3code的issue",
      attachments: [],
    };
    const response = {
      id: MessageId.make("final-response"),
      threadId: v2Projection.thread.id,
      runId: completed.id,
      nodeId: null,
      role: "assistant" as const,
      text: "Issue recorded",
      attachments: [],
      streaming: false,
      createdBy: "agent" as const,
      creationSource: "provider" as const,
      createdAt: DateTime.makeUnsafe("2026-10-26T03:05:35.947Z"),
      updatedAt: DateTime.makeUnsafe("2026-10-26T03:05:35.947Z"),
    };
    return {
      ...v2Projection,
      runs: [completed, promoted],
      messages: [response],
      turnItems: [input] as const,
    };
  }

  it("presents the completed response after its queued follow-up was promoted to steer", () => {
    const projection = promotedQueueProjection();
    const latest = deriveLatestThreadRun(projection);

    expect(latest).toMatchObject({
      runId: RunId.make("response"),
      status: "completed",
      assistantMessageId: MessageId.make("final-response"),
    });
    expect(runEndState(latest)).toEqual({
      kind: "ended",
      completedAt: "2026-10-26T03:05:36.145Z",
    });
    expect(deriveThreadActivityRun(projection)).toEqual(latest);
    expect(deriveThreadRuntime(projection)).toMatchObject({
      status: "completed",
      activeRunId: null,
    });
  });

  it("still presents an unstarted queue cancellation when its message was not promoted", () => {
    const projection = promotedQueueProjection(cancelledAfterResponse);
    const queuedInput = {
      ...projection.turnItems[0],
      runId: RunId.make("promoted-queue"),
      inputIntent: "queued_turn" as const,
    };
    const latest = deriveLatestThreadRun({ ...projection, turnItems: [queuedInput] });

    expect(latest).toMatchObject({
      runId: RunId.make("promoted-queue"),
      status: "cancelled",
      startedAt: null,
      assistantMessageId: null,
    });
    expect(runEndState(latest)?.kind).toBe("stopped");
    expect(deriveLatestThreadRun({ ...projection, turnItems: [] })).toEqual(latest);
  });

  it("does not hide a different cancelled queue because another message was promoted", () => {
    const projection = promotedQueueProjection();
    const cancelled = {
      ...run("cancelled-queue", 3, "cancelled"),
      startedAt: null,
      completedAt: cancelledAfterResponse,
    };

    expect(
      deriveLatestThreadRun({ ...projection, runs: [...projection.runs, cancelled] }),
    ).toMatchObject({
      runId: cancelled.id,
      status: "cancelled",
      assistantMessageId: null,
    });
  });

  it.each([
    ["failed", "failed"],
    ["interrupted", "stopped"],
    ["cancelled", "stopped"],
    ["rolled_back", "rolledBack"],
  ] as const)("preserves the responding run's real %s outcome after promotion", (status, kind) => {
    const projection = promotedQueueProjection();
    const latest = deriveLatestThreadRun({
      ...projection,
      runs: projection.runs.map((candidate) =>
        candidate.id === RunId.make("response") ? { ...candidate, status } : candidate,
      ),
    });

    expect(latest).toMatchObject({
      runId: RunId.make("response"),
      status,
      assistantMessageId: MessageId.make("final-response"),
    });
    expect(runEndState(latest)?.kind).toBe(kind);
  });

  it.each(["running", "waiting"] as const)(
    "keeps the promoted input attached to its %s run without end feedback",
    (status) => {
      const projection = promotedQueueProjection();
      const active = {
        ...projection,
        runs: projection.runs.map((candidate) =>
          candidate.id === RunId.make("response")
            ? { ...candidate, status, completedAt: null }
            : candidate,
        ),
      };
      const latest = deriveLatestThreadRun(active);

      expect(latest).toMatchObject({ runId: RunId.make("response"), status });
      expect(deriveThreadActivityRun(active)).toEqual(latest);
      expect(deriveThreadRuntime(active)?.status).toBe(status);
      expect(runEndState(latest)).toBeNull();
    },
  );

  it("ignores a held queue after promotion and presents it again when resumed", () => {
    const projection = promotedQueueProjection();
    const held = { ...run("held", 3, "queued"), queueHeld: true };

    expect(
      deriveLatestThreadRun({ ...projection, runs: [...projection.runs, held] }),
    ).toMatchObject({
      runId: RunId.make("response"),
      status: "completed",
    });
    expect(
      deriveLatestThreadRun({
        ...projection,
        runs: [...projection.runs, { ...held, queueHeld: false }],
      }),
    ).toMatchObject({ runId: held.id, status: "queued" });
  });

  it("still holds completion for background work after a queued input was promoted", () => {
    const projection = promotedQueueProjection();
    const background: Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }> = {
      id: TurnItemId.make("background-work"),
      threadId: projection.thread.id,
      runId: RunId.make("response"),
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 3,
      type: "dynamic_tool",
      status: "running",
      title: "Watch build",
      toolName: "watch_build",
      input: {},
      startedAt: now,
      completedAt: null,
      updatedAt: now,
    };
    const pending = { ...projection, turnItems: [...projection.turnItems, background] };

    expect(deriveLatestThreadRun(pending)?.status).toBe("completed");
    expect(deriveThreadRuntime(pending)).toMatchObject({ status: "idle", activeRunId: null });
    expect(
      deriveThreadRuntime({
        ...pending,
        runs: pending.runs.map((candidate) =>
          candidate.id === background.runId
            ? { ...candidate, status: "failed" as const }
            : candidate,
        ),
      }),
    ).toMatchObject({ status: "failed", activeRunId: null });
  });

  it("names a starting provider by its instance display name, falling back to the driver label", () => {
    const startingRun = run("run-starting", 1, "starting");
    const projection = { ...v2Projection, runs: [startingRun], updatedAt: now };
    const instanceId = startingRun.providerInstanceId;
    const driver = ProviderDriverKind.make("acpRegistry");

    expect(
      deriveThreadActivityRun(projection, [{ instanceId, driver, displayName: "OMP" }])
        ?.providerStartingLabel,
    ).toBe("Starting OMP");
    expect(
      deriveThreadActivityRun(projection, [{ instanceId, driver, displayName: undefined }])
        ?.providerStartingLabel,
    ).toBe("Starting ACP Registry");
  });
});

describe("formatSelectedEffort", () => {
  const selection = (id: string, value: string) => ({
    instanceId: ProviderInstanceId.make("pi"),
    model: "pi-model",
    options: [{ id, value }],
  });

  it("shows the picker's label for an explicit effort and keeps unknown values", () => {
    const descriptors = [
      {
        id: "effort",
        label: "Effort",
        type: "select" as const,
        options: [{ id: "xhigh", label: "Extra High" }],
      },
    ];
    expect(formatSelectedEffort(selection("effort", "xhigh"), descriptors)).toBe("Extra High");
    expect(formatSelectedEffort(selection("effort", "legacy"), descriptors)).toBe("legacy");
    expect(formatSelectedEffort(selection("thinking", "high"))).toBe("high");
  });
});

describe("presentRunStop", () => {
  const signal = (type: "run_interrupt_request" | "run_interrupt_result", runId: RunId) => ({
    id: TurnItemId.make(`${type}:${runId}`),
    threadId: v2Projection.thread.id,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: type === "run_interrupt_result" ? ("interrupted" as const) : ("completed" as const),
    title: "Interrupt",
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    type,
    message: "Stopped by user",
  });
  const running = run("run-stopping", 1, "running");
  const request = signal("run_interrupt_request", running.id);

  it.each([
    {
      name: "a Stop the agent is winding down",
      runs: [running],
      turnItems: [request],
      state: "stopping",
    },
    {
      name: "a Stop the provider never confirmed",
      runs: [running],
      turnItems: [{ ...request, unresponsiveAt: now }],
      state: "unresponsive",
    },
    {
      name: "a Stop that ended the run",
      runs: [running],
      turnItems: [request, signal("run_interrupt_result", running.id)],
      state: null,
    },
    {
      name: "a settled run's background work still stopping",
      runs: [{ ...running, status: "completed" as const, completedAt: now }],
      turnItems: [request],
      state: null,
    },
    {
      name: "a settled run whose background work ignored Stop",
      runs: [{ ...running, status: "completed" as const, completedAt: now }],
      turnItems: [{ ...request, unresponsiveAt: now }],
      state: "unresponsive",
    },
  ])("presents $name", ({ runs, turnItems, state }) => {
    expect(presentRunStop({ runs, turnItems })?.state ?? null).toBe(state);
  });
});

describe("deriveRunlessWorkStartedAt", () => {
  const later = DateTime.makeUnsafe("2026-07-28T10:05:00.000Z");
  const rootTurn = (
    status: OrchestrationV2ExecutionNode["status"],
    startedAt = now,
  ): OrchestrationV2ExecutionNode => ({
    id: NodeId.make("child-root"),
    threadId: v2Projection.thread.id,
    runId: null,
    parentNodeId: null,
    rootNodeId: NodeId.make("child-root"),
    kind: "root_turn",
    status,
    countsForRun: false,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    runtimeRequestId: null,
    checkpointScopeId: null,
    startedAt,
    completedAt: null,
  });

  const nativeChild = {
    ...v2Projection,
    thread: {
      ...v2Projection.thread,
      creationSource: "provider" as const,
      lineage: {
        parentThreadId: ThreadId.make("parent"),
        relationshipToParent: "subagent" as const,
        rootThreadId: ThreadId.make("parent"),
      },
    },
  };

  it("times a provider-native subagent from its runless root turn while it works", () => {
    const projection = {
      ...nativeChild,
      thread: {
        ...nativeChild.thread,
        activeProviderThreadId: ProviderThreadId.make("native-child"),
      },
      nodes: [rootTurn("running", later)],
    };
    expect(deriveRunlessWorkStartedAt(projection)).toBe("2026-07-28T10:05:00.000Z");
    expect(deriveThreadRuntime(projection)).toBeNull();
  });

  it("ignores root turns that belong to a run, and threads the provider does not run", () => {
    const owned = { ...rootTurn("running"), runId: RunId.make("run-1") };
    expect(deriveRunlessWorkStartedAt({ ...nativeChild, nodes: [owned] })).toBeNull();
    expect(
      deriveRunlessWorkStartedAt({ ...v2Projection, nodes: [rootTurn("running")] }),
    ).toBeNull();
  });
});

describe("deriveProviderSubagentStatus", () => {
  const root = {
    id: NodeId.make("child-root"),
    threadId: v2Projection.thread.id,
    runId: null,
    parentNodeId: null,
    rootNodeId: NodeId.make("child-root"),
    kind: "root_turn" as const,
    status: "completed" as const,
    countsForRun: false,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    runtimeRequestId: null,
    checkpointScopeId: null,
    startedAt: now,
    completedAt: now,
  };
  const child = (creationSource: "provider" | "mcp") => ({
    ...v2Projection,
    thread: {
      ...v2Projection.thread,
      creationSource,
      lineage: {
        parentThreadId: ThreadId.make("parent"),
        relationshipToParent: "subagent" as const,
        rootThreadId: ThreadId.make("parent"),
      },
    },
    nodes: [root],
  });

  it("leaves T3 delegated tasks and ordinary threads alone", () => {
    expect(deriveProviderSubagentStatus(child("mcp"))).toBeNull();
    expect(deriveProviderSubagentStatus({ ...v2Projection, nodes: [root] })).toBeNull();
  });
});

describe("provider-reported model selection", () => {
  const selected = { ...v2Projection.thread.modelSelection, model: "fixture-model" };

  const reported = { ...selected, options: [{ id: "reasoningEffort", value: "default" }] };

  const providerThread = {
    id: ProviderThreadId.make("active"),
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: selected.instanceId,
    providerSessionId: ProviderSessionId.make("session"),
    appThreadId: v2Projection.thread.id,
    ownerNodeId: null,
    nativeThreadRef: null,
    nativeConversationHeadRef: null,
    status: "idle" as const,
    firstRunOrdinal: null,
    lastRunOrdinal: null,
    handoffIds: [],
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    nativeMetadata: { modelSelection: reported },
  };

  const projection = {
    ...v2Projection,
    thread: { ...v2Projection.thread, activeProviderThreadId: providerThread.id },
    providerThreads: [providerThread],
  };

  it("reads only the active provider thread's reported selection", () => {
    expect(deriveReportedModelSelection(projection)).toBe(reported);
    expect(
      deriveReportedModelSelection({
        ...projection,
        thread: { ...projection.thread, activeProviderThreadId: null },
      }),
    ).toBeNull();
    expect(
      deriveReportedModelSelection({
        ...projection,
        providerThreads: [
          { ...providerThread, providerInstanceId: ProviderInstanceId.make("other") },
        ],
      }),
    ).toBeNull();
  });
});

describe("formatModelSelectionEffort", () => {
  it("labels an old Ultracode effort by the effort it runs at", () => {
    const models = [
      {
        slug: "claude-opus-5-5",
        name: "Claude Opus 5.5",
        isCustom: false,
        capabilities: createModelCapabilities({
          optionDescriptors: [
            {
              id: "effort",
              label: "Reasoning",
              type: "select",
              options: [
                { id: "high", label: "High", isDefault: true },
                { id: "xhigh", label: "Extra High" },
              ],
            },
            { id: "ultracode", label: "Ultracode", type: "boolean" },
          ],
        }),
      },
    ];
    const selection = createModelSelection(
      ProviderInstanceId.make("claudeAgent"),
      "claude-opus-5-5",
      [{ id: "effort", value: "ultracode" }],
    );

    expect(formatModelSelectionEffort(selection, models)).toBe("Extra High");
  });

  it("reads ACP thought_level and role: reasoning controls for cataloged and uncataloged models", () => {
    const models = [
      {
        slug: "gemini-4-neon",
        name: "Gemini 4 Neon",
        isCustom: false,
        capabilities: createModelCapabilities({
          optionDescriptors: [
            {
              id: "thought_level",
              label: "Thinking",
              type: "select",
              role: "reasoning",
              options: [
                { id: "medium", label: "Medium", isDefault: true },
                { id: "high", label: "High" },
              ],
            },
          ],
        }),
      },
      {
        slug: "acp-custom-agent",
        name: "ACP Custom Agent",
        isCustom: false,
        capabilities: createModelCapabilities({
          optionDescriptors: [
            {
              id: "custom_thinking_mode",
              label: "Thinking",
              type: "select",
              role: "reasoning",
              options: [{ id: "deep", label: "Deep" }],
            },
          ],
        }),
      },
    ];
    const antigravitySelection = createModelSelection(
      ProviderInstanceId.make("antigravity"),
      "gemini-4-neon",
      [{ id: "thought_level", value: "high" }],
    );
    const customSelection = createModelSelection(
      ProviderInstanceId.make("acpRegistry"),
      "acp-custom-agent",
      [{ id: "custom_thinking_mode", value: "deep" }],
    );
    const uncatalogedSelection = createModelSelection(
      ProviderInstanceId.make("antigravity"),
      "gemini-4-neon-preview",
      [{ id: "thought_level", value: "high" }],
    );

    expect(formatModelSelectionEffort(antigravitySelection, models)).toBe("High");
    expect(formatModelSelectionEffort(customSelection, models)).toBe("Deep");
    expect(
      formatSubagentEffort({
        modelSlug: "gemini-4-neon-preview",
        modelSelection: uncatalogedSelection,
        provider: { driver: ProviderDriverKind.make("antigravity"), models },
      }),
    ).toBe("high");
  });
});

describe("isBackgroundWorkStopPending", () => {
  const sent = { threadKey: "env:thread", taskIds: ["dev-server"], retryAt: null };
  const accepted = { ...sent, retryAt: 10_000 };
  const tasks = [{ taskId: "dev-server" }];

  it("ends once the stopped tasks leave, even if new work starts", () => {
    expect(isBackgroundWorkStopPending(accepted, "env:thread", [], false)).toBe(false);
    expect(isBackgroundWorkStopPending(accepted, "env:thread", [{ taskId: "next" }], false)).toBe(
      false,
    );
  });

  it("allows retry at the deadline even if a stopped task remains", () => {
    const request = { ...accepted, retryAt: 10_000 };
    expect(isBackgroundWorkStopPending(request, "env:thread", tasks, false)).toBe(true);
    expect(isBackgroundWorkStopPending(request, "env:thread", tasks, true)).toBe(false);
  });

  it("only applies to the thread that sent the Stop", () => {
    expect(isBackgroundWorkStopPending(null, "env:thread", tasks, false)).toBe(false);
    expect(isBackgroundWorkStopPending(sent, "env:other", tasks, false)).toBe(false);
  });
});

describe("presentProviderGoal", () => {
  it("rolls token counts that round to 1000k over to 1m", () => {
    const usage = (tokensUsed: number) =>
      presentProviderGoal(
        { objective: "Ship the feature", status: "active", tokensUsed, tokenBudget: 2_000_000 },
        true,
      ).usage;
    expect(usage(999_499)).toBe("999k / 2m tokens");
    expect(usage(999_500)).toBe("1m / 2m tokens");
    expect(usage(999_999)).toBe("1m / 2m tokens");
    expect(usage(1_000_000)).toBe("1m / 2m tokens");
    expect(
      presentProviderGoal(
        {
          objective: "Ship the feature",
          status: "paused",
          tokensUsed: 999_500,
          tokenBudget: 999_500,
        },
        false,
      ).usage,
    ).toBe("1m / 1m tokens");
  });
});

describe("presentPendingBackgroundWork", () => {
  it.each(["Subagent:", "Subagent:   "])(
    "falls back to the subagent noun when %s has no display name",
    (description) => {
      const presentation = presentPendingBackgroundWork([
        { taskId: "unnamed", kind: "subagent", description },
      ]);

      expect(presentation?.title).toBe("Waiting on a subagent");
      expect(presentation?.items[0]?.label).toBe("subagent");
    },
  );

  it.each([
    "/root/luna_window_properties",
    "Subagent: /root/luna_window_properties",
    "/root/parent/luna_window_properties",
  ])("uses the subagent display name for %s", (description) => {
    const childThreadId = ThreadId.make("thread:luna");
    const presentation = presentPendingBackgroundWork([
      { taskId: "luna", kind: "subagent", description, childThreadId },
    ]);

    expect(presentation).toEqual({
      title: "Waiting · Luna Window Properties",
      items: [
        {
          taskId: "luna",
          kind: "subagent",
          label: "Luna Window Properties",
          childThreadId,
          needsUserAction: false,
        },
      ],
      waiting: true,
    });
  });

  it("formats subagent names in a mixed roster and preserves command descriptions", () => {
    const presentation = presentPendingBackgroundWork([
      { taskId: "cmd", kind: "command", description: "/root/run_tests" },
      { taskId: "luna", kind: "subagent", description: "/root/luna_window_properties" },
      { taskId: "review", kind: "subagent", description: "Review src/math.ts" },
    ]);

    expect(presentation?.title).toBe("Waiting on 2 subagents and 1 command");
    expect(presentation?.items.map((item) => item.label)).toEqual([
      "Luna Window Properties",
      "Review src/math.ts",
      "/root/run_tests",
    ]);
  });

  it("names a single piece of work by kind", () => {
    expect(
      presentPendingBackgroundWork([
        { taskId: "a", kind: "subagent", description: "Review src/math.ts" },
      ])?.title,
    ).toBe("Waiting · Review src/math.ts");
    expect(presentPendingBackgroundWork([{ taskId: "a", kind: "monitor" }])?.title).toBe(
      "Running a monitor",
    );
    expect(
      presentPendingBackgroundWork([{ taskId: "a", kind: "monitor", awaited: true }]),
    ).toMatchObject({
      title: "Waiting on a monitor",
      waiting: true,
    });
    expect(presentPendingBackgroundWork([])).toBeNull();
  });

  it("says commands and monitors are running unless awaited", () => {
    expect(
      presentPendingBackgroundWork([
        { taskId: "dev", kind: "command", description: "Start the shared dev server" },
      ]),
    ).toMatchObject({ title: "Running · Start the shared dev server", waiting: false });
    expect(presentPendingBackgroundWork([{ taskId: "a", kind: "command" }])).toMatchObject({
      title: "Running a command",
      waiting: false,
    });
    expect(
      presentPendingBackgroundWork([
        { taskId: "a", kind: "command", description: "vp run dev" },
        { taskId: "b", kind: "command", description: "tailscale serve" },
      ]),
    ).toMatchObject({ title: "Running 2 commands", waiting: false });
    const background = [
      { taskId: "a", kind: "command", description: "vp run dev" },
      { taskId: "b", kind: "monitor", description: "Watch PR checks" },
    ] as const;
    expect(presentPendingBackgroundWork(background)).toMatchObject({
      title: "Running 1 command and 1 monitor",
      waiting: false,
    });
    for (const awaitedKind of ["command", "monitor"] as const) {
      expect(
        presentPendingBackgroundWork(
          background.map((task) => (task.kind === awaitedKind ? { ...task, awaited: true } : task)),
        ),
      ).toMatchObject({
        title: "Waiting on 1 command and 1 monitor",
        waiting: true,
        items: [
          { taskId: "a", kind: "command", label: "vp run dev" },
          { taskId: "b", kind: "monitor", label: "Watch PR checks" },
        ],
      });
    }
  });

  it("groups work by kind, subagents first, and keeps each name", () => {
    const presentation = presentPendingBackgroundWork([
      { taskId: "cmd", kind: "command", description: "npm test" },
      {
        taskId: "b",
        kind: "subagent",
        description: "Write tests",
        childThreadId: ThreadId.make("thread:b"),
      },
      { taskId: "a", kind: "subagent", description: "Review src/math.ts" },
    ]);
    expect(presentation?.title).toBe("Waiting on 2 subagents and 1 command");
    expect(presentation?.items.map((item) => [item.kind, item.label, item.childThreadId])).toEqual([
      ["subagent", "Write tests", "thread:b"],
      ["subagent", "Review src/math.ts", undefined],
      ["command", "npm test", undefined],
    ]);
  });

  it("names generic work, including rosters from servers that predate kinds", () => {
    expect(
      presentPendingBackgroundWork([
        { taskId: "bash", kind: "command", description: "Background sleep" },
        { taskId: "watch", kind: "monitor" },
        { taskId: "other", kind: "background_task" },
      ])?.title,
    ).toBe("Waiting on 1 command, 1 monitor and 1 background task");
    expect(presentPendingBackgroundWork([{ taskId: "old", kind: "background_task" }])?.title).toBe(
      "Waiting on a background task",
    );
  });
});

import { threadRuntimeCanArchive, type ThreadRuntimeSummary } from "./models.ts";

import { createI18n } from "../i18n/index.ts";

import { runEndState } from "../runEndState.ts";

describe("formatModelSelectionEffort", () => {
  const instanceId = ProviderInstanceId.make("claudeAgent");
  const selection = (options?: ReadonlyArray<{ id: string; value: string }>) => ({
    instanceId,
    model: "claude-sonnet-5",
    ...(options === undefined ? {} : { options }),
  });
  const catalog = (descriptor: { id?: string; currentValue?: string }) => [
    {
      slug: "claude-sonnet-5",
      name: "Claude Sonnet 5",
      isCustom: false,
      capabilities: {
        optionDescriptors: [
          {
            id: "effort",
            label: "Reasoning",
            type: "select" as const,
            options: [
              { id: "medium", label: "Medium" },
              { id: "high", label: "High", isDefault: true },
              { id: "xhigh", label: "Extra High" },
            ],
            ...descriptor,
          },
        ],
      },
    },
  ];

  it.each(["effort", "reasoning_effort"])(
    "names stored and matching reported %s, preferring the stored choice",
    (id) => {
      expect(formatModelSelectionEffort(selection([{ id, value: "xhigh" }]), catalog({ id }))).toBe(
        "Extra High",
      );
      const reported = selection([{ id, value: "xhigh" }]);
      expect(formatModelSelectionEffort(selection(), catalog({ id }), reported)).toBe("Extra High");
      expect(
        formatModelSelectionEffort(selection([{ id, value: "medium" }]), catalog({ id }), reported),
      ).toBe("Medium");
      expect(
        formatModelSelectionEffort(
          selection([{ id, value: "retired-effort" }]),
          catalog({ id, currentValue: "medium" }),
          reported,
        ),
      ).toBeNull();
    },
  );

  it("shows nothing when neither the selection nor the provider states an effort", () => {
    expect(formatModelSelectionEffort(selection(), catalog({}))).toBeNull();
    expect(formatModelSelectionEffort(selection(), catalog({ currentValue: "medium" }))).toBeNull();
    expect(
      formatModelSelectionEffort(selection(), catalog({}), {
        ...selection([{ id: "effort", value: "xhigh" }]),
        model: "claude-opus-5-5",
      }),
    ).toBeNull();
    expect(
      formatModelSelectionEffort(selection(), catalog({}), {
        ...selection([{ id: "effort", value: "xhigh" }]),
        instanceId: ProviderInstanceId.make("claudeAgent-other"),
      }),
    ).toBeNull();
  });

  it("localizes the subagent effort display without changing its selected native value", () => {
    const selected = selection([{ id: "effort", value: "xhigh" }]);
    const t = createI18n().getFixedT("zh");
    expect(formatModelSelectionEffort(selected, catalog({}), null, t)).toBe("Extra High");
    expect(selected.options).toEqual([{ id: "effort", value: "xhigh" }]);
  });

  it("shows nothing for a model the catalog does not describe", () => {
    expect(formatModelSelectionEffort(selection([{ id: "effort", value: "high" }]))).toBeNull();
    expect(
      formatModelSelectionEffort(
        { ...selection(), model: "claude-haiku-4-5" },
        catalog({ currentValue: "medium" }),
      ),
    ).toBeNull();
  });
});

describe("threadRuntimeCanArchive", () => {
  const runtime = (
    status: ThreadRuntimeSummary["status"],
    activeRunId: ThreadRuntimeSummary["activeRunId"],
  ): ThreadRuntimeSummary => ({
    status,
    activeRunId,
    providerInstanceId: v2Projection.thread.providerInstanceId,
    providerName: null,
    lastError: null,
    updatedAt: DateTime.formatIso(now),
  });

  it.each(["preparing", "starting", "running"] as const)(
    "blocks archive while a provider is %s",
    (status) => {
      expect(threadRuntimeCanArchive(runtime(status, RunId.make(`run-${status}`)))).toBe(false);
    },
  );

  it("only blocks a queued runtime when a provider run remains attached", () => {
    expect(threadRuntimeCanArchive(runtime("queued", RunId.make("run-queued")))).toBe(false);
    expect(threadRuntimeCanArchive(runtime("queued", null))).toBe(true);
  });

  it("allows waiting and idle threads", () => {
    expect(threadRuntimeCanArchive(runtime("waiting", RunId.make("run-finished")))).toBe(true);
    expect(threadRuntimeCanArchive(runtime("idle", null))).toBe(true);
  });
});

it("localizes execution summaries without changing goals, task identity or provider text", () => {
  const goal = {
    objective: "Keep user objective 原文",
    status: "paused" as const,
    tokensUsed: 12000,
    tokenBudget: 50000,
    checks: 2,
  };
  expect(presentProviderGoal(goal, false, resolveChineseMessage)).toMatchObject({
    title: "目标已暂停",
    objective: goal.objective,
    usage: "12k / 50k Token · 2 项检查",
  });
  expect(providerGoalControls({ goal, driver: undefined, busy: false }).canResume).toBe(true);
  const tasks = [
    { taskId: "task:one", kind: "subagent" as const, description: "Review src/math.ts 原文" },
    { taskId: "task:two", kind: "command" as const },
  ];
  const chinese = presentPendingBackgroundWork(tasks, resolveChineseMessage)!;
  expect(chinese.title).toBe("正在等待 1 个子智能体 和 1 条命令");
  expect(chinese.items.map((item) => [item.taskId, item.kind, item.label])).toEqual([
    ["task:one", "subagent", "Review src/math.ts 原文"],
    ["task:two", "command", "命令"],
  ]);
  expect(
    formatProviderSubagentStatus(
      {
        status: "completed",
        startedAt: "2026-07-28T10:00:00Z",
        completedAt: "2026-07-28T10:00:34Z",
      },
      0,
      resolveChineseMessage,
    ),
  ).toBe("已完成，用时 34 秒");
  expect(presentProviderGoal(goal, false).title).toBe("Goal paused");
  expect(presentPendingBackgroundWork(tasks, resolveChineseMessage)?.items[0]?.label).toBe(
    "Review src/math.ts 原文",
  );
});

describe("session-scoped ACP configuration", () => {
  const instanceId = ProviderInstanceId.make("local-acp");
  const provider: ServerProvider = {
    instanceId,
    driver: ProviderDriverKind.make("acpRegistry"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "unknown" },
    checkedAt: "2026-10-23T00:00:00.000Z",
    slashCommands: [],
    skills: [],
    models: ["graded", "plain"].map((slug) => ({
      slug,
      name: slug,
      isCustom: false,
      capabilities: {
        optionDescriptors: [
          { id: "preview", label: "Preview", type: "boolean", currentValue: true },
        ],
      },
    })),
  };
  const depth: ProviderOptionDescriptor = {
    id: "vendor.depth",
    label: "Reasoning",
    category: "thought_level",
    type: "select",
    currentValue: "high",
    options: [{ id: "high", label: "High" }],
  };
  it("projects each session without mutating public preview or reviving options for a plain model", () => {
    const a = applyThreadProviderConfiguration([provider], {
      modelSelection: { instanceId, model: "graded" },
      optionDescriptors: [depth],
    });
    const b = applyThreadProviderConfiguration([provider], {
      modelSelection: { instanceId, model: "plain" },
      optionDescriptors: [],
    });
    expect(a[0]?.models[0]?.capabilities?.optionDescriptors).toEqual([depth]);
    expect(b[0]?.models[1]?.capabilities?.optionDescriptors).toEqual([]);
    expect(provider.models[0]?.capabilities?.optionDescriptors?.[0]?.id).toBe("preview");
    const advertised = {
      modelSelection: { instanceId, model: "session-only" },
      models: [
        { id: "session-only", name: "Session Model" },
        { id: "plain", name: "Plain Model" },
      ],
      optionDescriptors: [depth],
    };
    const session = applyThreadProviderConfiguration([provider], advertised);
    expect(session[0]?.models.map(({ slug, name }) => ({ slug, name }))).toEqual([
      { slug: "session-only", name: "Session Model" },
      { slug: "plain", name: "Plain Model" },
    ]);
    expect(session[0]?.models[0]?.capabilities?.optionDescriptors).toEqual([depth]);
    expect(
      applyThreadProviderConfiguration([provider], { ...advertised, models: [] })[0]?.models.map(
        ({ slug }) => slug,
      ),
    ).toEqual(["session-only"]);
    const defaultProvider = {
      ...provider,
      models: [{ ...provider.models[0]!, isDefault: true }],
    };
    expect(
      applyThreadProviderConfiguration([defaultProvider], {
        modelSelection: { instanceId, model: null },
        optionDescriptors: [depth],
      })[0]?.models[0]?.capabilities?.optionDescriptors,
    ).toEqual(provider.models[0]?.capabilities?.optionDescriptors);
    expect(
      applyThreadProviderConfiguration([provider], {
        modelSelection: { instanceId: ProviderInstanceId.make("other"), model: "graded" },
        optionDescriptors: [],
      })[0],
    ).toBe(provider);
  });
  it("recognizes arbitrary classified select and boolean IDs without reinterpreting another category", () => {
    const selection = { instanceId, model: "graded" };
    const model = {
      slug: "graded",
      name: "Graded",
      isCustom: false,
      capabilities: { optionDescriptors: [depth] },
    };
    expect(formatModelSelectionEffort(selection, [model])).toBe("High");
    expect(
      formatModelSelectionEffort(selection, [
        {
          ...model,
          capabilities: {
            optionDescriptors: [
              {
                id: "arbitrary-toggle",
                category: "thought_level",
                label: "Thinking",
                type: "boolean",
                currentValue: true,
              },
            ],
          },
        },
      ]),
    ).toBe("On");
    expect(
      formatModelSelectionEffort(selection, [
        {
          ...model,
          capabilities: { optionDescriptors: [{ ...depth, id: "effort", category: "other" }] },
        },
      ]),
    ).toBeNull();
  });
  it("reads configuration only from the active thread with the matching instance", () => {
    expect(deriveThreadProviderConfiguration(v2Projection)).toBeNull();
  });
});

describe("deriveThreadPendingBackgroundTasks", () => {
  const providerInstanceId = v2Projection.thread.providerInstanceId;
  const runOf = (ordinal: number, status: string) => ({
    id: RunId.make(`run-${ordinal}`),
    ordinal,
    status,
  });
  const itemOf = (ordinal: number, type: string, nativeId: string, input: string) => ({
    id: TurnItemId.make(`item-${nativeId}`),
    type,
    status: "running",
    title: null,
    runId: RunId.make(`run-${ordinal}`),
    nativeItemRef: { nativeId },
    input,
  });
  const projection = (overrides: object) =>
    ({ ...v2Projection, ...overrides }) as unknown as typeof v2Projection;

  it("uses the shell's full roster when older subagent rows are outside loaded history", () => {
    const pendingBackgroundTasks = [
      { taskId: "older-child-1", kind: "subagent" },
      { taskId: "older-child-2", kind: "subagent" },
      { taskId: "recent-child", kind: "subagent" },
      { taskId: "shell-1", kind: "command", awaited: true },
    ] as const;
    const detail = projection({
      runs: [runOf(3, "completed")],
      turnItems: [itemOf(3, "subagent", "recent-child", "")],
    });

    expect(
      deriveThreadPendingBackgroundTasks(detail, { pendingBackgroundTasks, runtime: null }),
    ).toEqual(pendingBackgroundTasks);
    expect(
      deriveThreadPendingBackgroundTasks(detail, { pendingBackgroundTasks: [], runtime: null }),
    ).toEqual([]);
  });

  it.each(["queued", "preparing", "running"] as const)(
    "keeps an earlier run's background shell while a %s follow-up run has a foreground command",
    (followUpStatus) => {
      expect(
        deriveThreadPendingBackgroundTasks(
          projection({
            runs: [runOf(1, "completed"), runOf(2, followUpStatus)],
            turnItems: [
              itemOf(1, "command_execution", "shell-1", "sleep 600"),
              itemOf(2, "command_execution", "shell-2", "sleep 15"),
            ],
          }),
          {
            pendingBackgroundTasks: [],
            runtime: {
              status: followUpStatus,
              activeRunId: followUpStatus === "queued" ? null : RunId.make("run-2"),
              providerInstanceId,
              providerName: null,
              lastError: null,
              updatedAt: DateTime.formatIso(now),
            },
          },
        ),
      ).toEqual([{ taskId: "shell-1", runId: "run-1", description: "sleep 600", kind: "command" }]);
    },
  );

  it("does not list a live run's child from the provider roster as background", () => {
    // The roster is not run-tied; Muse keys it by the child session id its rows carry.
    expect(
      deriveThreadPendingBackgroundTasks(
        projection({
          runs: [runOf(1, "completed"), runOf(2, "running")],
          providerThreads: [
            {
              id: "provider-thread-1",
              providerInstanceId,
              pendingBackgroundTasks: [
                { taskId: "child-session-1", kind: "subagent" },
                { taskId: "child-session-2", kind: "subagent" },
              ],
            },
          ],
          turnItems: [
            { ...itemOf(1, "subagent", "child-session-1", ""), prompt: "child 1" },
            { ...itemOf(2, "subagent", "child-session-2", ""), prompt: "child 2" },
          ],
        }),
      ),
    ).toEqual([{ taskId: "child-session-1", kind: "subagent", providerInstanceId }]);
  });

  it("keeps an earlier run's roster-only monitor while a follow-up run executes", () => {
    // Claude completes the Monitor launch row on success; only the roster tracks the task.
    expect(
      deriveThreadPendingBackgroundTasks(
        projection({
          runs: [runOf(1, "completed"), runOf(2, "running")],
          providerThreads: [
            {
              id: "provider-thread-1",
              providerInstanceId,
              pendingBackgroundTasks: [{ taskId: "b1htjkjev", kind: "monitor" }],
            },
          ],
          turnItems: [
            { ...itemOf(1, "dynamic_tool", "toolu-monitor", ""), status: "completed" },
            itemOf(2, "command_execution", "shell-2", "sleep 15"),
          ],
        }),
      ),
    ).toEqual([{ taskId: "b1htjkjev", kind: "monitor" }]);
  });

  it("keeps the provider roster while a follow-up run only waits in the queue", () => {
    expect(
      deriveThreadPendingBackgroundTasks(
        projection({
          runs: [runOf(1, "waiting"), runOf(2, "queued")],
          providerThreads: [
            {
              id: "provider-thread-1",
              providerInstanceId,
              pendingBackgroundTasks: [{ taskId: "task-1", kind: "background_task" }],
            },
          ],
        }),
      ),
    ).toEqual([{ taskId: "task-1", kind: "background_task" }]);
  });
});

describe("usageLimitNoticeResetAt", () => {
  const runId = RunId.make("limited-run");
  const stoppedAt = "2026-07-28T10:00:00.000Z";
  const retryAt = "2026-07-28T10:02:00.000Z";
  const expired = "2026-07-28T09:00:00.000Z";
  const later = "2026-07-28T11:00:00.000Z";
  const recovery = { runId, resetAt: retryAt, autoResume: true, snooze: false };
  const cancelled = { ...recovery, autoResume: false };
  const snoozed = { ...cancelled, snooze: true };
  const otherRun = { ...recovery, runId: RunId.make("earlier-run") };
  it.each([
    ["the provider's later reset", later, recovery, null, stoppedAt, later],
    [
      "a retry armed for the run when the provider gave no reset",
      null,
      recovery,
      null,
      stoppedAt,
      retryAt,
    ],
    [
      "a retry armed for the run over an expired reset",
      expired,
      recovery,
      null,
      stoppedAt,
      retryAt,
    ],
    ["a retry the recovery's pending snooze holds", null, snoozed, retryAt, stoppedAt, retryAt],
    [
      "the expired reset when the recovery is for another run",
      expired,
      otherRun,
      null,
      stoppedAt,
      expired,
    ],
    [
      "nothing when the recovery's own reset has expired",
      null,
      { ...recovery, resetAt: expired },
      null,
      stoppedAt,
      null,
    ],
    [
      "the expired reset after auto-resume is cancelled",
      expired,
      cancelled,
      null,
      stoppedAt,
      expired,
    ],
    [
      "nothing after Stop holds the retry without auto-resume",
      null,
      cancelled,
      null,
      stoppedAt,
      null,
    ],
    ["nothing once the recovery's snooze has passed", null, snoozed, retryAt, retryAt, null],
  ] as const)("offers %s", (_label, resetAt, limitRecovery, snoozedUntil, now, expected) => {
    expect(
      usageLimitNoticeResetAt({
        runId,
        resetAt,
        stoppedAtMs: Date.parse(stoppedAt),
        recovery: limitRecovery,
        snoozedUntilMs: snoozedUntil === null ? null : Date.parse(snoozedUntil),
        nowMs: Date.parse(now),
      }),
    ).toBe(expected);
  });
});
