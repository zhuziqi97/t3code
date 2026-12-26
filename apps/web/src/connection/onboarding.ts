import {
  connectionRouteId,
  connectionRoutes,
  desktopTxyMode,
  ConnectionOnboarding,
  EnvironmentRegistry,
} from "@t3tools/client-runtime/connection";
import {
  createAtomCommandScheduler,
  createRuntimeCommand,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesktopSshEnvironmentTarget } from "@t3tools/contracts/ipc";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Effect from "effect/Effect";
import { connectionAtomRuntime } from "./runtime";
import { revokedDesktopEnvironments } from "../state/convene";
import * as SubscriptionRef from "effect/SubscriptionRef";

const onboardingScheduler = createAtomCommandScheduler();

export const connectPairing = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:connection:connect-pairing",
  scheduler: onboardingScheduler,
  concurrency: {
    mode: "singleFlight",
    key: (input: ConnectionOnboarding.PairingConnectionInput) => JSON.stringify(input),
  },
  execute: (input: ConnectionOnboarding.PairingConnectionInput) =>
    ConnectionOnboarding.ConnectionOnboarding.pipe(
      Effect.flatMap((onboarding) => onboarding.registerPairing(input)),
    ),
});

export const connectSshEnvironment = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:connection:connect-ssh",
  scheduler: onboardingScheduler,
  concurrency: {
    mode: "serial",
    key: (input: { readonly target: DesktopSshEnvironmentTarget }) => JSON.stringify(input.target),
  },
  execute: (input: ConnectionOnboarding.SshConnectionInput) =>
    ConnectionOnboarding.ConnectionOnboarding.pipe(
      Effect.flatMap((onboarding) => onboarding.registerSsh(input)),
    ),
});

export const reachesEnvironment = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:connection:reaches-environment",
  execute: (input: { readonly host: string; readonly environmentId: EnvironmentId }) =>
    ConnectionOnboarding.ConnectionOnboarding.pipe(
      Effect.flatMap((onboarding) => onboarding.reaches(input)),
    ),
});

export const connectConveneComputer = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:connection:open-convene-computer",
  scheduler: onboardingScheduler,
  concurrency: {
    mode: "serial",
    key: (input: ConnectionOnboarding.TxyConnectionInput) => input.connectionId,
  },
  execute: (input: ConnectionOnboarding.TxyConnectionInput) =>
    ConnectionOnboarding.ConnectionOnboarding.pipe(
      Effect.flatMap((onboarding) => onboarding.registerTxy(input)),
    ),
});

export const closeConveneComputer = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:connection:close-convene-computer",
  scheduler: onboardingScheduler,
  concurrency: {
    mode: "serial",
    key: (input: { readonly environmentId: EnvironmentId; readonly connectionId: string }) =>
      input.connectionId,
  },
  execute: (input: { readonly environmentId: EnvironmentId; readonly connectionId: string }) =>
    EnvironmentRegistry.EnvironmentRegistry.pipe(
      Effect.flatMap((registry) => registry.closeTxy(input.environmentId, input.connectionId)),
    ),
});

export const removeRevokedDesktopConnections = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:connection:remove-revoked-desktop-connections",
  execute: Effect.fn("Web.removeRevokedDesktopConnections")(function* (
    deviceId: string,
    atoms: AtomRegistry.AtomRegistry,
  ) {
    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    const entries = yield* SubscriptionRef.get(registry.entries);
    for (const [id, entry] of entries) {
      const routes = connectionRoutes(entry);
      for (const route of routes) {
        const connectionId = connectionRouteId(route.target);
        if (!connectionId.startsWith(`convene-desktop:${deviceId}:`)) continue;
        if (entry.enabled && desktopTxyMode(route) !== undefined) {
          atoms.update(revokedDesktopEnvironments, (ids) => new Set(ids).add(id));
        }
        // Removing the managed route must not dial a saved address on the same machine.
        if (routes.length > 1 && entry.enabled) yield* registry.setEnabled(id, false);
        yield* registry.closeTxy(id, connectionId);
      }
    }
  }),
});
