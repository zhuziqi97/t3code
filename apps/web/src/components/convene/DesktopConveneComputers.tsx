import { useAtomSet } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type DesktopBridge,
  type DesktopConveneAccount,
  type DesktopConveneComputer,
} from "@t3tools/contracts/ipc";
import {
  connectionRouteId,
  connectionRoutes,
  connectionStatusTitle,
} from "@t3tools/client-runtime/connection";
import {
  conveneComputerDirectory,
  type ConveneRunnerPreference,
} from "@t3tools/client-runtime/convene-computer-directory";

import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";

import {
  type DesktopComputerFailure,
  desktopComputerFailureText,
  openDesktopComputer,
} from "../../connection/desktopConvene";
import { environmentCatalog } from "../../connection/catalog";
import { closeConveneComputer, connectConveneComputer } from "../../connection/onboarding";
import { revokedDesktopEnvironments } from "../../state/convene";
import type { EnvironmentPresentation } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/settingsLayout";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

type AccountBridge = NonNullable<DesktopBridge["conveneAccount"]>;
type Bindings = Readonly<Record<string, ConveneRunnerPreference>>;
const NO_BINDINGS: Bindings = {};

function accountBindingKey(deviceId: string) {
  return `convene:desktop-computers:${deviceId}`;
}

function readBindings(deviceId: string): Bindings {
  try {
    const raw: unknown = JSON.parse(
      window.localStorage.getItem(accountBindingKey(deviceId)) ?? "{}",
    );
    if (raw === null || typeof raw !== "object") return NO_BINDINGS;
    return Object.fromEntries(
      Object.entries(raw).flatMap(([runnerId, environmentId]) =>
        typeof environmentId === "string" && environmentId.length > 0
          ? [[runnerId, { environmentId: EnvironmentId.make(environmentId) }]]
          : [],
      ),
    );
  } catch {
    return NO_BINDINGS;
  }
}

function storeBindings(deviceId: string, bindings: Bindings) {
  try {
    const pairs = Object.entries(bindings).map(([runnerId, binding]) => [
      runnerId,
      binding.environmentId,
    ]);
    window.localStorage.setItem(
      accountBindingKey(deviceId),
      JSON.stringify(Object.fromEntries(pairs)),
    );
  } catch {
    // The live catalog still holds the verified binding when storage is unavailable.
  }
}

export function DesktopConveneComputers({
  bridge,
  environments,
}: {
  readonly bridge: AccountBridge;
  readonly environments: ReadonlyArray<EnvironmentPresentation>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const urlId = useId();
  const [base, setBase] = useState("");
  const [account, setAccount] = useState<DesktopConveneAccount | null>(null);
  const [runners, setRunners] = useState<ReadonlyArray<DesktopConveneComputer>>([]);
  const [bindings, setBindings] = useState<Bindings>(NO_BINDINGS);
  const [loadingAccount, setLoadingAccount] = useState(true);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<
    "revoked" | "load" | "list" | "signIn" | "signOut" | "cancel" | null
  >(null);
  const [rowError, setRowError] = useState<{
    runnerId: string;
    reason: DesktopComputerFailure;
  } | null>(null);
  const [approval, setApproval] = useState<"idle" | "waiting" | "cancelled">("idle");
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const reopen = useRef(false);
  const inFlight = useRef(false);
  const setRevoked = useAtomSet(revokedDesktopEnvironments);
  const register = useAtomCommand(connectConveneComputer, { reportFailure: false });
  const disconnect = useAtomCommand(closeConveneComputer, { reportFailure: false });
  const setEnabled = useAtomCommand(environmentCatalog.setEnabled, { reportFailure: false });

  // Initial discovery can revoke the device before React commits the loaded account.
  const currentAccount = useRef<DesktopConveneAccount | null>(null);
  function updateAccount(next: DesktopConveneAccount | null) {
    currentAccount.current = next;
    setAccount(next);
    setConfirmSignOut(false);
    setRowError(null);
    setBindings(next ? readBindings(next.deviceId) : NO_BINDINGS);
  }

  const onAccountLoaded = useEffectEvent(updateAccount);
  const handleRevoked = useEffectEvent((deviceId: string) => {
    if (currentAccount.current?.deviceId !== deviceId) return;
    setBase(currentAccount.current.base);
    updateAccount(null);
    setRunners([]);
    setFailure("revoked");
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Load the desktop-owned account and directory when this settings section mounts.
  useEffect(() => {
    let mounted = true;
    const unsubscribe = bridge.onRevoked(handleRevoked);
    void (async () => {
      try {
        const current = await bridge.get();
        if (!mounted) return;
        if (current !== null) {
          onAccountLoaded(current);
          const computers = await bridge.list();
          if (mounted) setRunners(computers);
        }
      } catch {
        if (mounted) setFailure((current) => current ?? (currentAccount.current ? "list" : "load"));
      }
      if (mounted) setLoadingAccount(false);
    })();
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [bridge]);

  const prefix = account ? `convene-desktop:${account.deviceId}:` : null;
  const verifiedConnections = new Map<
    string,
    { readonly environmentId: EnvironmentId; readonly connectionId: string }
  >();
  const savedEnvironments = environments.flatMap((environment) => {
    const routes = connectionRoutes(environment.entry);
    let independentlySaved = false;
    for (const route of routes) {
      const connectionId = connectionRouteId(route.target);
      if (prefix && connectionId.startsWith(prefix)) {
        verifiedConnections.set(connectionId.slice(prefix.length), {
          environmentId: environment.environmentId,
          connectionId,
        });
      } else if (!connectionId.startsWith("convene-desktop:")) {
        independentlySaved = true;
      }
    }
    return independentlySaved ? [{ ...environment, isPinned: environment.pinned }] : [];
  });
  const { accountComputers, standaloneEnvironments } = conveneComputerDirectory({
    runners,
    verifiedConnections,
    preferences: bindings,
    savedEnvironments,
  });
  const desktopRunners = new Map(runners.map((runner) => [runner.runner_id, runner]));

  async function run(
    operation:
      | "list"
      | "signOut"
      | "signIn"
      | { runnerId: string; action: "connect" | "disconnect" | "authorization" },
    action: () => Promise<void>,
  ) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFailure(null);
    if (typeof operation !== "string") setRowError(null);
    try {
      await action();
    } catch {
      if (operation === "signIn") setApproval("idle");
      if (typeof operation !== "string") {
        if (currentAccount.current)
          setRowError({ runnerId: operation.runnerId, reason: operation.action });
      } else {
        setFailure(
          (current) =>
            current ?? (operation === "signIn" && currentAccount.current ? "list" : operation),
        );
      }
    }
    inFlight.current = false;
    setBusy(false);
  }

  async function signIn() {
    let next: DesktopConveneAccount | null;
    do {
      reopen.current = false;
      setApproval("waiting");
      next = await bridge.signIn(base);
    } while (!next && reopen.current);
    setApproval(next ? "idle" : "cancelled");
    if (!next) return;
    setRevoked(new Set<EnvironmentId>());
    updateAccount(next);
    setRunners(await bridge.list());
  }

  async function cancelApproval(restart: boolean) {
    reopen.current = restart;
    setApproval("idle");
    try {
      await bridge.cancelSignIn();
    } catch {
      reopen.current = false;
      setFailure("cancel");
      setApproval("waiting");
    }
  }

  async function removeLocalConnection(input: {
    readonly environmentId: EnvironmentId;
    readonly connectionId: string;
  }) {
    const result = await disconnect(input);
    if (!AsyncResult.isSuccess(result))
      throw new Error("Could not close the saved desktop connection.");
  }

  async function signOut() {
    for (const runtime of verifiedConnections.values()) await removeLocalConnection(runtime);
    await bridge.signOut();
    updateAccount(null);
    setRunners([]);
  }

  async function open(runner: DesktopConveneComputer) {
    if (!account) return;
    const runnerId = runner.runner_id;
    const expectedEnvironmentId =
      verifiedConnections.get(runnerId)?.environmentId ?? bindings[runnerId]?.environmentId;
    const connectionId = `convene-desktop:${account.deviceId}:${runnerId}`;
    const opened = await openDesktopComputer({
      bridge,
      connectionId,
      expectedEnvironmentId,
      label: runner.name,
      register,
      enable: async (environmentId) => {
        // A separately saved route keeps its disabled state across registration.
        const saved = environments.find(
          (environment) => environment.environmentId === environmentId,
        );
        if (saved?.entry.enabled !== false) return;
        const enabled = await setEnabled({ environmentId, enabled: true });
        if (!AsyncResult.isSuccess(enabled)) {
          await removeLocalConnection({ environmentId, connectionId });
          throw new Error("Could not enable the desktop connection.");
        }
      },
    });
    if (currentAccount.current?.deviceId !== account.deviceId) return;
    if (typeof opened === "string") {
      setRowError({ runnerId, reason: opened });
      return;
    }
    const next = { ...bindings, [runnerId]: opened };
    setBindings(next);
    storeBindings(account.deviceId, next);
    setRunners((current) =>
      current.map((item) => (item.runner_id === runnerId ? { ...item, sessionOpen: true } : item)),
    );
  }

  async function close(runnerId: string) {
    const runtime = verifiedConnections.get(runnerId);
    if (runtime) await removeLocalConnection(runtime);
    await bridge.close(runnerId).finally(() => {
      setRunners((current) =>
        current.map((item) =>
          item.runner_id === runnerId ? { ...item, sessionOpen: false } : item,
        ),
      );
    });
  }

  return (
    <SettingsSection
      id="convene-desktop-computers"
      title={gt`Access other computers`}
      variant="plain"
    >
      <div className="space-y-4 p-4">
        {failure ? (
          <Alert variant="error">
            <AlertDescription>
              {failure === "revoked"
                ? gt`Your Convene authorization expired. Sign in again.`
                : failure === "signIn"
                  ? gt`Could not sign in. Try signing in again.`
                  : failure === "signOut"
                    ? gt`Could not sign out. Try again.`
                    : failure === "cancel"
                      ? gt`Could not cancel sign-in. Try again.`
                      : failure === "load"
                        ? gt`Could not load your account. Reopen settings to try again.`
                        : gt`Could not load your computers. Select Refresh to try again.`}
            </AlertDescription>
          </Alert>
        ) : null}
        <p className="text-sm text-muted-foreground">
          {gt`Disconnect closes only this computer’s session on this device. Separately saved connections and agent permissions are managed independently.`}
        </p>
        {loadingAccount ? (
          <p className="text-sm text-muted-foreground">{gt`Loading computers…`}</p>
        ) : account ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-sm font-medium">{account.displayName || account.username}</span>
            {confirmSignOut ? (
              <div className="space-y-2">
                <p className="text-sm">{gt`Signing out closes all connections opened with this account on this device. Computers stay paired.`}</p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    onClick={() => setConfirmSignOut(false)}
                  >{gt`Cancel`}</Button>
                  <Button
                    variant="destructive"
                    onClick={() => {
                      setConfirmSignOut(false);
                      void run("signOut", signOut);
                    }}
                  >{gt`Disconnect and sign out`}</Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    void run("list", async () => {
                      const list = await bridge.list();
                      setRunners(list);
                      setRowError((current) => {
                        const target = list.find((item) => item.runner_id === current?.runnerId);
                        return target && target.sessionOpen === (current?.reason === "disconnect")
                          ? current
                          : null;
                      });
                    })
                  }
                >{gt`Refresh`}</Button>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    if (
                      verifiedConnections.size > 0 ||
                      runners.some((runner) => runner.sessionOpen)
                    ) {
                      setConfirmSignOut(true);
                    } else {
                      void run("signOut", signOut);
                    }
                  }}
                >{gt`Sign out`}</Button>
              </div>
            )}
          </div>
        ) : (
          <form
            className="max-w-sm space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              void run("signIn", signIn);
            }}
          >
            <Label htmlFor={urlId}>{gt`Convene platform address`}</Label>
            <Input
              id={urlId}
              type="url"
              value={base}
              onChange={(event) => setBase(event.target.value)}
              disabled={busy}
            />
            {approval === "cancelled" && (
              <p
                role="status"
                className="text-sm text-muted-foreground"
              >{gt`Sign-in cancelled.`}</p>
            )}
            {approval === "waiting" ? (
              <div className="space-y-2">
                <p role="status">{gt`Waiting for browser approval…`}</p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void cancelApproval(true)}
                  >{gt`Reopen browser`}</Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void cancelApproval(false)}
                  >{gt`Cancel`}</Button>
                </div>
              </div>
            ) : (
              <Button type="submit" disabled={busy}>{gt`Sign in with Convene`}</Button>
            )}
          </form>
        )}
        {account ? (
          accountComputers.length === 0 ? (
            failure === "list" ? null : (
              <p className="text-sm text-muted-foreground">{gt`No computers are linked to this Convene account.`}</p>
            )
          ) : (
            <ul className="divide-y divide-border border-y">
              {accountComputers.map(({ runner, environmentId }) => {
                const computer = desktopRunners.get(runner.runner_id);
                if (!computer) return null;
                const connection = verifiedConnections.has(runner.runner_id)
                  ? environments.find((environment) => environment.environmentId === environmentId)
                      ?.connection
                  : undefined;
                const reason = rowError?.runnerId === runner.runner_id ? rowError.reason : null;
                const status =
                  computer.authorized === false
                    ? computer.preauth_status === "READY"
                      ? gt`Authorization required`
                      : computer.preauth_status === "UNSUPPORTED"
                        ? gt`Update C3 Code on this computer to allow access.`
                        : gt`Reconnect this computer to Convene, then refresh.`
                    : connection && (computer.sessionOpen || connection.phase === "error")
                      ? connectionStatusTitle({ ...connection, error: null }, messages)
                      : runner.online
                        ? gt`Available`
                        : gt`Offline`;
                return (
                  <li
                    key={runner.runner_id}
                    className="flex items-center justify-between gap-3 py-2.5"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium">{runner.name}</div>
                      <div className="text-xs text-muted-foreground">{status}</div>
                      {accountComputers.some(
                        (other) => other.runner !== runner && other.runner.name === runner.name,
                      ) ? (
                        <div className="break-all text-xs text-muted-foreground">
                          {environmentId ?? runner.runner_id}
                        </div>
                      ) : null}
                      {reason && (
                        <p role="alert" className="text-sm text-destructive wrap-anywhere">
                          {runner.name} · {desktopComputerFailureText(reason, gt)}
                        </p>
                      )}
                    </div>
                    {(computer.authorized ||
                      (computer.authorized === false && computer.preauth_status === "READY")) &&
                      bridge.setGrant && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busy || confirmSignOut}
                          onClick={() =>
                            void run(
                              { runnerId: runner.runner_id, action: "authorization" },
                              async () => {
                                const runtime = verifiedConnections.get(runner.runner_id);
                                await bridge.setGrant?.({
                                  runnerId: runner.runner_id,
                                  expectedDeviceId: account.deviceId,
                                  allow: !computer.authorized,
                                });
                                if (computer.authorized && runtime)
                                  await removeLocalConnection(runtime);
                                setRunners(await bridge.list());
                              },
                            )
                          }
                        >
                          {computer.authorized ? gt`Revoke access` : gt`Allow access`}
                        </Button>
                      )}
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={
                        busy ||
                        confirmSignOut ||
                        (!computer.sessionOpen && !(computer.authorized ?? runner.online))
                      }
                      onClick={() =>
                        void run(
                          {
                            runnerId: runner.runner_id,
                            action: computer.sessionOpen ? "disconnect" : "connect",
                          },
                          () => (computer.sessionOpen ? close(runner.runner_id) : open(computer)),
                        )
                      }
                    >
                      {computer.sessionOpen ? gt`Disconnect` : gt`Connect`}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )
        ) : null}
        {standaloneEnvironments.length > 0 ? (
          <div className="space-y-2">
            <h3 className="text-sm font-medium">{gt`Separately saved connections`}</h3>
            <ul className="divide-y divide-border border-y">
              {standaloneEnvironments.map((environment) => (
                <li
                  key={environment.environmentId}
                  className="flex items-center justify-between gap-3 py-2.5"
                >
                  <span className="truncate text-sm">{environment.label}</span>
                  <span className="text-xs text-muted-foreground">
                    {connectionStatusTitle(environment.connection, messages)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </SettingsSection>
  );
}
