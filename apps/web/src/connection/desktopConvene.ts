import type { ConnectionOnboarding } from "@t3tools/client-runtime/connection";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesktopBridge, DesktopConveneFailureStage } from "@t3tools/contracts/ipc";
import type { useGT } from "gt-react";

export type DesktopComputerFailure =
  | typeof DesktopConveneFailureStage.Type
  | "denied"
  | "register"
  | "enable"
  | "connect"
  | "authorization"
  | "disconnect";

export function desktopComputerFailureText(
  reason: DesktopComputerFailure,
  gt: ReturnType<typeof useGT>,
) {
  switch (reason) {
    case "denied":
      return gt`Access to this computer was denied.`;
    case "list":
      return gt`Could not check this computer’s availability. Try connecting again.`;
    case "close":
      return gt`Could not close the previous session. Try connecting again.`;
    case "relay":
      return gt`The cloud relay is unavailable. Try connecting again later.`;
    case "open":
      return gt`Could not start a session. Try connecting again later.`;
    case "activation":
      return gt`The session could not be activated. Try connecting again later.`;
    case "register":
      return gt`Could not verify or register this computer. Check the target in Convene settings.`;
    case "enable":
      return gt`Could not enable this computer. Check its connection in settings.`;
    case "authorization":
      return gt`Could not update access. Refresh to check permissions.`;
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
      let stage: DesktopComputerFailure = "register";
      try {
        const { signal } = controller;
        signal.throwIfAborted();
        const result = await input.register(
          { ...route, label: input.label, ...expected },
          { signal },
        );
        signal.throwIfAborted();
        if (result._tag !== "Success") throw new Error("Desktop connection failed.");
        stage = "enable";
        await input.enable(result.value);
        signal.throwIfAborted();
        return { environmentId: result.value };
      } catch {
        await bridge.close(runnerId, route.httpBaseUrl).catch(() => {});
        return controller.signal.aborted ? ("denied" as const) : stage;
      }
    } finally {
      unsubscribe();
    }
  });
}
