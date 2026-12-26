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
  const [failure, setFailure] = useState<"revoked" | "denied" | "temporary" | null>(null);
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
        if (mounted) setFailure((current) => current ?? "temporary");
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

  async function run(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFailure(null);
    try {
      await action();
    } catch {
      setFailure((current) => current ?? "temporary");
    }
    inFlight.current = false;
    setBusy(false);
  }

  async function signIn() {
    const next = await bridge.signIn(base);
    if (!next) return;
    setRevoked(new Set<EnvironmentId>());
    updateAccount(next);
    setRunners(await bridge.list());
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
    const route = await bridge.open({
      runnerId,
      ...(expectedEnvironmentId === undefined ? {} : { expectedEnvironmentId }),
    });
    if (route === null) {
      setFailure("denied");
      return;
    }
    const registerConnection = async () => {
      const result = await register({
        ...route,
        label: runner.name,
        ...(expectedEnvironmentId === undefined ? {} : { expectedEnvironmentId }),
      });
      if (!AsyncResult.isSuccess(result)) throw new Error("Could not open the desktop connection.");
      // A separately saved route keeps the environment's disabled state across registration.
      const saved = environments.find((environment) => environment.environmentId === result.value);
      if (saved?.entry.enabled === false) {
        const enabled = await setEnabled({ environmentId: result.value, enabled: true });
        if (!AsyncResult.isSuccess(enabled)) {
          await removeLocalConnection({
            environmentId: result.value,
            connectionId: route.connectionId,
          });
          throw new Error("Could not enable the desktop connection.");
        }
      }
      const next = { ...bindings, [runnerId]: { environmentId: result.value } };
      setBindings(next);
      storeBindings(account.deviceId, next);
      setRunners((current) =>
        current.map((item) =>
          item.runner_id === runnerId ? { ...item, sessionOpen: true } : item,
        ),
      );
    };
    await registerConnection().catch(async (error: unknown) => {
      await bridge.close(runnerId).catch(() => {});
      throw error;
    });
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
    <SettingsSection id="convene-desktop-computers" title={gt`My computers`} variant="plain">
      <div className="space-y-4 p-4">
        {failure ? (
          <Alert variant="error">
            <AlertDescription>
              {failure === "revoked"
                ? gt`Your Convene authorization expired. Sign in again.`
                : failure === "denied"
                  ? gt`Access to this computer was denied.`
                  : gt`Could not complete this Convene action. Try again.`}
            </AlertDescription>
          </Alert>
        ) : null}
        {loadingAccount ? (
          <p className="text-sm text-muted-foreground">{gt`Loading computers…`}</p>
        ) : account ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-sm font-medium">{account.displayName || account.username}</span>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => void run(async () => setRunners(await bridge.list()))}
              >{gt`Refresh`}</Button>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => void run(signOut)}
              >{gt`Sign out`}</Button>
            </div>
          </div>
        ) : (
          <form
            className="max-w-sm space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              void run(signIn);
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
            <Button type="submit" disabled={busy}>
              {busy ? gt`Waiting for browser approval…` : gt`Sign in with Convene`}
            </Button>
          </form>
        )}
        {account ? (
          accountComputers.length === 0 ? (
            <p className="text-sm text-muted-foreground">{gt`No computers are linked to this Convene account.`}</p>
          ) : (
            <ul className="divide-y divide-border border-y">
              {accountComputers.map(({ runner, environmentId }) => {
                const computer = desktopRunners.get(runner.runner_id);
                if (!computer) return null;
                const connection = verifiedConnections.has(runner.runner_id)
                  ? environments.find((environment) => environment.environmentId === environmentId)
                      ?.connection
                  : undefined;
                const status =
                  connection && (computer.sessionOpen || connection.phase === "error")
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
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy || (!computer.sessionOpen && !runner.online)}
                      onClick={() =>
                        void run(() =>
                          computer.sessionOpen ? close(runner.runner_id) : open(computer),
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
            <h3 className="text-sm font-medium">{gt`Other computers`}</h3>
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
