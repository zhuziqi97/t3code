import type { SupervisorConnectionState } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts";

import type { RunnerConnectionIssue } from "./conveneAccess";
import type { ConveneRunner } from "./conveneAccountApi";
import type { SavedConveneAccount } from "./conveneAccountStorage";

type ConveneComputerState = {
  readonly account: SavedConveneAccount | null;
  readonly runners: ReadonlyArray<ConveneRunner>;
  readonly relays: ReadonlyMap<string, { readonly environmentId: EnvironmentId }>;
  readonly unreachable: ReadonlyMap<string, RunnerConnectionIssue>;
};

export function conveneComputerStatus(
  state: ConveneComputerState & { readonly issue: string | null },
  runnerId: string,
  runner = state.runners.find((item) => item.runner_id === runnerId),
) {
  if (state.account?.preferences[runnerId]?.disabled) return "disabled";
  // A failed refresh leaves the previous list and relay handles in place.
  if (state.issue === "network" || state.issue === "unavailable") return state.issue;
  if (!runner) return "missing";
  if (runner.online === false) return "offline";
  if (runner.online !== true) return "unavailable";
  const failure = state.unreachable.get(runnerId);
  if (failure !== undefined) return failure ?? "unavailable";
  return state.relays.has(runnerId) ? "online" : "connecting";
}

export function hasUsableConveneComputer(
  state: ConveneComputerState,
  entries: ReadonlyMap<EnvironmentId, { readonly enabled: boolean }>,
) {
  return state.runners.some((runner) => {
    const relay = state.relays.get(runner.runner_id);
    return (
      relay &&
      runner.online &&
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

export function conveneComputerRows(
  state: ConveneComputerState,
  directEnvironments: ReadonlyMap<EnvironmentId, { readonly isPinned: boolean }>,
) {
  return state.runners
    .map((runner) => {
      const preference = state.account?.preferences[runner.runner_id];
      const environmentId =
        state.relays.get(runner.runner_id)?.environmentId ?? preference?.environmentId;
      const direct = environmentId ? directEnvironments.get(environmentId) : undefined;
      return {
        runner,
        localEnvironmentId: direct ? environmentId : undefined,
        pinned: direct?.isPinned ?? preference?.pinned ?? false,
        enabled: !preference?.disabled,
      };
    })
    .sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        Number(b.runner.online) - Number(a.runner.online) ||
        a.runner.name.localeCompare(b.runner.name),
    );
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
