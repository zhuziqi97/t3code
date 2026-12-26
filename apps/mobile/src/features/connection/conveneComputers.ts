import type { SupervisorConnectionState } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import type { RunnerConnectionIssue } from "./conveneAccess";
import type { ConveneRunner } from "./conveneAccountApi";
import type { SavedConveneAccount } from "./conveneAccountStorage";

export type ConveneCloudStatus = "online" | "connecting" | "reconnecting" | "alternate";

export type ConveneCloudProbeResult = "ended" | "revoked" | "healthy" | "undecided";

export function conveneCloudRelayRecovery<T extends { readonly cloudStatus?: ConveneCloudStatus }>(
  relay: T,
  result: ConveneCloudProbeResult,
):
  | { readonly action: "keep" }
  | { readonly action: "remove" }
  | {
      readonly action: "replace";
      readonly relay: T & { readonly cloudStatus: "reconnecting"; readonly sessionEnded: true };
    } {
  if (result === "ended")
    return {
      action: "replace",
      relay: { ...relay, cloudStatus: "reconnecting", sessionEnded: true },
    };
  if (result === "revoked") return { action: "remove" };
  return { action: "keep" };
}

export function createConveneCloudObserver(routeId: string) {
  let previousFailure: "refused" | "authentication" | "transport" | undefined;
  return (
    state: Pick<SupervisorConnectionState, "phase" | "attempt" | "lastFailure" | "refusedRouteIds">,
    activeRouteId: string | undefined,
  ): { status: ConveneCloudStatus; check: boolean } => {
    const refused = state.refusedRouteIds.includes(routeId);
    const failure = refused
      ? "refused"
      : state.phase === "blocked" && state.lastFailure?.reason === "authentication"
        ? "authentication"
        : state.phase === "backoff" && state.attempt >= 2
          ? "transport"
          : undefined;
    const check = failure !== undefined && failure !== previousFailure;
    if (failure || state.phase === "connected") previousFailure = failure;
    if (state.phase === "connected") {
      if (!refused && activeRouteId === routeId) return { status: "online", check };
      if (activeRouteId && activeRouteId !== routeId) return { status: "alternate", check };
    }
    const connecting =
      state.phase === "available" || (state.phase === "connecting" && !previousFailure);
    return { status: connecting ? "connecting" : "reconnecting", check };
  };
}

type ConveneComputerState = {
  readonly account: SavedConveneAccount | null;
  readonly runners: ReadonlyArray<ConveneRunner>;
  readonly relays: ReadonlyMap<
    string,
    {
      readonly environmentId: EnvironmentId;
      readonly expiresAt?: number;
      readonly cloudStatus?: ConveneCloudStatus;
    }
  >;
  readonly unreachable: ReadonlyMap<string, RunnerConnectionIssue>;
};

export function conveneComputerStatus(
  state: ConveneComputerState & { readonly issue: string | null },
  runnerId: string,
  runner = state.runners.find((item) => item.runner_id === runnerId),
) {
  if (state.account?.preferences[runnerId]?.disabled) return "disabled";
  const relay = state.relays.get(runnerId);
  const status = (relay?.expiresAt ?? 0) > Date.now() ? relay?.cloudStatus : undefined;
  if (status === "online" || status === "alternate") return status;
  const failure = state.unreachable.get(runnerId);
  if (state.account && !state.issue && runner?.online && (failure === 401 || failure === 403))
    return "denied";
  if (status) return status;
  if (state.issue === "network" || state.issue === "unavailable") return state.issue;
  if (!runner) return "missing";
  if (!runner.online) return "not-connected";
  if (failure !== undefined) return failure ?? "unavailable";
  return relay && !relay.cloudStatus ? "online" : "connecting";
}

export function hasUsableConveneComputer(
  state: ConveneComputerState,
  entries: ReadonlyMap<EnvironmentId, { readonly enabled: boolean }>,
) {
  return state.runners.some((runner) => {
    const relay = state.relays.get(runner.runner_id);
    const usable = relay?.cloudStatus
      ? (relay.expiresAt ?? 0) > Date.now() &&
        (relay.cloudStatus === "online" ||
          relay.cloudStatus === "alternate" ||
          (relay.cloudStatus === "connecting" && runner.online))
      : runner.online;
    return (
      relay &&
      usable &&
      !state.account?.preferences[runner.runner_id]?.disabled &&
      !state.unreachable.has(runner.runner_id) &&
      entries.get(relay.environmentId)?.enabled === true
    );
  });
}

export function rememberObservedComputers(
  previous: ReadonlyMap<string, string>,
  runners: ReadonlyArray<ConveneRunner>,
) {
  const observed = new Map(previous);
  for (const runner of runners) {
    if (runner.online && runner.last_seen_at) observed.set(runner.runner_id, runner.last_seen_at);
  }
  return observed;
}

// A runner can return while the phone is still in the same thread. Only a new
// account route can replace a session belonging to the previous runner process.
export function createConveneRecovery(refresh: () => void) {
  const failed = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active = false;
  let fastUntil = 0;
  function reset() {
    failed.clear();
    fastUntil = 0;
    clearTimeout(timer);
  }
  function stop() {
    active = false;
    clearTimeout(timer);
  }
  function schedule() {
    if (!active) return;
    clearTimeout(timer);
    const recovering = failed.size > 0 && Date.now() < fastUntil;
    timer = setTimeout(refresh, recovering ? 5_000 : 30_000);
  }
  function start() {
    active = true;
    refresh();
  }
  function observe(id: string) {
    let wasConnected = false;
    return (state: Pick<SupervisorConnectionState, "phase" | "attempt" | "lastFailure">) => {
      if (state.phase === "connected") {
        wasConnected = true;
        failed.delete(id);
        return;
      }
      if (
        (state.phase === "blocked" && state.lastFailure?.reason === "authentication") ||
        (state.phase === "backoff" && state.attempt >= 2)
      ) {
        if (failed.has(id)) return;
        failed.add(id);
        // A fresh registration may already be in backoff. Bound its retries even
        // when the supervisor reports several failures inside the same interval.
        if (wasConnected && active) {
          // Only an interrupted live connection starts a burst. A computer
          // left off overnight stays invalid until the regular poll sees it.
          fastUntil = Date.now() + 30_000;
          refresh();
        }
        wasConnected = false;
      }
    };
  }
  return { failed, start, schedule, stop, observe, reset };
}
