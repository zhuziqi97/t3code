import type { ConnectionOnboarding } from "@t3tools/client-runtime/connection";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesktopBridge } from "@t3tools/contracts/ipc";
import type { useGT } from "gt-react";

export type DesktopComputerFailure = "denied" | "open" | "activation" | "connect" | "disconnect";

export function desktopComputerFailureText(
  reason: DesktopComputerFailure,
  gt: ReturnType<typeof useGT>,
) {
  switch (reason) {
    case "denied":
      return gt`Access to this computer was denied.`;
    case "open":
      return gt`Could not start a session. Try connecting again later.`;
    case "activation":
      return gt`The session could not be activated. Try connecting again later.`;
    case "disconnect":
      return gt`Could not disconnect. Refresh to check the session.`;
    case "connect":
      return gt`Could not connect. Check the computer and try again.`;
  }
}

type AccountBridge = NonNullable<DesktopBridge["conveneAccount"]>;

export async function openDesktopComputer(input: {
  readonly bridge: AccountBridge;
  readonly connectionId: string;
  readonly expectedEnvironmentId: EnvironmentId | undefined;
  readonly label: string;
  readonly register: (
    route: ConnectionOnboarding.TxyConnectionInput,
    options: { signal: AbortSignal },
  ) => Promise<AtomCommandResult<EnvironmentId, unknown>>;
  readonly enable: (environmentId: EnvironmentId) => Promise<void>;
}) {
  const { bridge, connectionId, expectedEnvironmentId } = input;
  // Settings and chat (including pop-outs) must not replace one another's pending session.
  return navigator.locks.request(connectionId, { ifAvailable: true }, async (lock) => {
    if (!lock) throw new Error("Computer connection in progress.");
    const account = await bridge.get();
    const prefix = account && `convene-desktop:${account.deviceId}:`;
    if (!account || !prefix || !connectionId.startsWith(prefix)) {
      throw new Error("Desktop account changed.");
    }
    const runnerId = connectionId.slice(prefix.length);
    if (!runnerId || runnerId.includes(":")) throw new Error("Invalid desktop computer.");
    const controller = new AbortController();
    const unsubscribe = bridge.onRevoked((deviceId) => {
      if (deviceId === account.deviceId) controller.abort();
    });
    try {
      const expected = expectedEnvironmentId === undefined ? {} : { expectedEnvironmentId };
      const route = await bridge.open({
        runnerId,
        expectedDeviceId: account.deviceId,
        ...expected,
      });
      if (route === null) return "denied" as const;
      if ("unavailableAt" in route) return route.unavailableAt;
      if (route.connectionId !== connectionId) throw new Error("Desktop connection changed.");
      try {
        const { signal } = controller;
        signal.throwIfAborted();
        const result = await input.register(
          { ...route, label: input.label, ...expected },
          { signal },
        );
        signal.throwIfAborted();
        if (result._tag !== "Success") throw new Error("Desktop connection failed.");
        await input.enable(result.value);
        return { environmentId: result.value };
      } catch (error) {
        await bridge.close(runnerId, route.httpBaseUrl).catch(() => {});
        throw error;
      }
    } finally {
      unsubscribe();
    }
  });
}
