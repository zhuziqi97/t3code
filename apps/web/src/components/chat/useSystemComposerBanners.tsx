import {
  connectionRouteId,
  connectionRoutes,
  desktopTxyMode,
  isEnvironmentConnectionAttempting,
} from "@t3tools/client-runtime/connection";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { useTranslate } from "../../i18n";

import { msg, useGT, useMessages } from "gt-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";

import { useStableCallback } from "../../hooks/useStableCallback";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type EnvironmentConnectionPresentation } from "@t3tools/client-runtime/connection";
import { useAtomValue } from "@effect/atom-react";
import { type ReactNode, useState } from "react";
import { useNavigate, useRouter } from "@tanstack/react-router";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { WifiOffIcon } from "lucide-react";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { environmentCatalog } from "../../connection/catalog";
import {
  type DesktopComputerFailure,
  desktopComputerFailureText,
  openDesktopComputer,
} from "../../connection/desktopConvene";
import { revokedDesktopEnvironments } from "../../state/convene";
import { closeConveneComputer, connectConveneComputer } from "../../connection/onboarding";
import { serverUpdateStageLabel } from "../ServerUpdateAction.logic";
import { retryClerkLoad } from "../clerk/clerkLoadFailure";
import { ConnectionDiagnosisHeadline } from "../settings/ConnectionDiagnosisDetails";
import { isDesktopLocalConnectionTarget } from "../../connection/desktopLocal";
import {
  useEnvironmentDisconnectDelay,
  useEnvironmentStateHeldFor,
} from "../../hooks/useEnvironmentDisconnectDelay";
import { serverEnvironment } from "../../state/server";
import { type EnvironmentPresentation } from "../../state/environments";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";
import { ENVIRONMENT_RECONNECT_WARNING_GRACE_MS } from "../ChatView.logic";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { serverUpdateFailureText } from "@t3tools/client-runtime/state/server";
import { ServerUpdateAction, ServerUpdateErrorText } from "../ServerUpdateAction";
import { useAutoBalanceUpdateBanner } from "./useAutoBalanceUpdateBanner";
import { ComposerServerUpdateIcon } from "./ComposerServerUpdateStatus";
import {
  dismissServerUpdateFailure,
  isServerUpdateFailureDismissed,
  resolveServerConfigVersionMismatch,
  resolveServerSelfUpdateCapability,
  supportsDesktopAppUpdate,
} from "../../versionSkew";

export type EnvironmentUnavailableState = {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connection: EnvironmentConnectionPresentation;
};

export function EnvironmentReconnectActions({
  phase,
  attempting,
  retrying,
  disconnecting,
  disconnectAction,
  onRetry,
}: {
  readonly attempting?: boolean;
  readonly retrying?: boolean;
  readonly disconnecting?: boolean;
  readonly phase: EnvironmentConnectionPresentation["phase"];
  readonly disconnectAction: ReactNode;
  readonly onRetry: () => void;
}) {
  const gt = useGT();
  const isRetrying = retrying === true || attempting === true || phase === "connecting";
  return (
    <>
      {disconnectAction}
      <Button
        size="xs"
        variant="ghost"
        disabled={isRetrying || disconnecting === true}
        aria-busy={isRetrying || undefined}
        onClick={onRetry}
      >
        {isRetrying ? gt`Retrying…` : phase === "reconnecting" ? gt`Retry now` : gt`Reconnect`}
      </Button>
    </>
  );
}

interface SystemComposerBannersInput {
  readonly activeEnvironment: EnvironmentPresentation | null;
  readonly activeEnvironmentUnavailable: boolean;
  readonly activeEnvironmentUnavailableState: EnvironmentUnavailableState | null;
  readonly activeThreadEnvironmentId: EnvironmentId | null;
  readonly serverConfig: EnvironmentPresentation["serverConfig"] | null;
  readonly hasMultipleRegisteredEnvironments: boolean;
  readonly automaticEnvironment: boolean;
  readonly autoUpdateEnvironments: ReadonlyArray<EnvironmentPresentation>;
}

/**
 * The composer banners about the machine itself: offline or reconnecting,
 * a server update, and auto-balanced machines that need one.
 */
export function useSystemComposerBanners(input: SystemComposerBannersInput) {
  const t = useTranslate();
  const {
    activeEnvironment,
    activeEnvironmentUnavailable,
    activeEnvironmentUnavailableState,
    activeThreadEnvironmentId,
    serverConfig,
    hasMultipleRegisteredEnvironments,
    automaticEnvironment,
    autoUpdateEnvironments,
  } = input;
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const router = useRouter();
  const onRoute = useOwnerWindow() === window;
  const retryEnvironment = useAtomCommand(environmentCatalog.retryNow, { reportFailure: false });
  const register = useAtomCommand(connectConveneComputer, { reportFailure: false });
  const revoked = useAtomValue(revokedDesktopEnvironments);
  const [openingComputer, setOpeningComputer] = useState(false);
  const [retryingEnvironment, setRetryingEnvironment] = useState(false);
  const [disconnectingEnvironment, setDisconnectingEnvironment] = useState(false);
  const closeComputer = useAtomCommand(closeConveneComputer, { reportFailure: false });
  const setEnvironmentEnabled = useAtomCommand(environmentCatalog.setEnabled, {
    reportFailure: false,
  });
  const activeEnvironmentConnectionPhase = activeEnvironment?.connection.phase ?? "available";
  const managedRoutes =
    activeEnvironmentUnavailable && activeEnvironment
      ? connectionRoutes(activeEnvironment.entry).filter(
          (route) => desktopTxyMode(route) !== undefined,
        )
      : [];
  const activeReconnectingEnvironmentId =
    activeEnvironmentConnectionPhase === "connecting" ||
    activeEnvironmentConnectionPhase === "reconnecting"
      ? (activeEnvironment?.environmentId ?? null)
      : null;
  // Each reconnect attempt gets its own grace period, including a later one to
  // the same environment.
  const reconnectWarningGraceElapsed = useEnvironmentStateHeldFor(
    activeReconnectingEnvironmentId,
    ENVIRONMENT_RECONNECT_WARNING_GRACE_MS,
  );
  const handleReconnectActiveEnvironment = async (environmentId: EnvironmentId) => {
    if (
      openingComputer ||
      retryingEnvironment ||
      disconnectingEnvironment ||
      activeEnvironment?.environmentId !== environmentId ||
      isEnvironmentConnectionAttempting(activeEnvironment.connection)
    )
      return;
    if (managedRoutes.length || revoked.has(environmentId)) {
      const bridge = window.desktopBridge?.conveneAccount;
      const [route] = managedRoutes;
      const failed = (reason: DesktopComputerFailure) =>
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: `${activeEnvironment.label} · ${messages(msg("Could not reconnect environment"))}`,
            description: desktopComputerFailureText(reason, gt),
          }),
        );
      if (!bridge || !route || managedRoutes.length !== 1 || revoked.has(environmentId)) {
        failed(revoked.has(environmentId) ? "denied" : "connect");
        return;
      }
      setOpeningComputer(true);
      const opened = await openDesktopComputer({
        bridge,
        connectionId: connectionRouteId(route.target),
        expectedEnvironmentId: environmentId,
        label: activeEnvironment.label,
        register,
        enable: async () => {
          if (activeEnvironment.entry.enabled) return;
          const enabled = await setEnvironmentEnabled({ environmentId, enabled: true });
          if (enabled._tag === "Failure") throw squashAtomCommandFailure(enabled);
        },
      }).catch(() => null);
      setOpeningComputer(false);
      if (!opened || typeof opened === "string") failed(opened ?? "connect");
      return;
    }
    // A retry does nothing while the environment is switched off.
    setRetryingEnvironment(true);
    const result = await (activeEnvironment?.entry.enabled === false
      ? setEnvironmentEnabled({ environmentId, enabled: true })
      : retryEnvironment(environmentId));
    setRetryingEnvironment(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: messages(msg("Could not reconnect environment")),
          description: thrownErrorMessage(error, messages) ?? messages(msg("Failed to reconnect.")),
        }),
      );
    }
  };
  const handleReconnectActiveEnvironmentStable = useStableCallback(
    handleReconnectActiveEnvironment,
  );
  const disconnectDelayElapsed = useEnvironmentDisconnectDelay(
    activeEnvironmentUnavailable && activeEnvironment ? activeEnvironment.environmentId : null,
  );
  const canDisconnectActiveEnvironment =
    disconnectDelayElapsed &&
    activeEnvironment !== null &&
    activeEnvironment.entry.target._tag !== "PrimaryConnectionTarget" &&
    !isDesktopLocalConnectionTarget(activeEnvironment.entry.target);
  const handleDisconnectActiveEnvironment = async (environmentId: EnvironmentId) => {
    if (openingComputer || disconnectingEnvironment) return;
    setDisconnectingEnvironment(true);
    const pathname = router.latestLocation.pathname;
    const disconnect = async () => {
      // Disable first so removing a temporary route cannot dial another saved address.
      const result = await setEnvironmentEnabled({ environmentId, enabled: false });
      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) return false;
        throw squashAtomCommandFailure(result);
      }
      const bridge = window.desktopBridge?.conveneAccount;
      if (bridge && managedRoutes.length) {
        const account = await bridge.get();
        const prefix = account && `convene-desktop:${account.deviceId}:`;
        await Promise.all(
          managedRoutes.map(async (route) => {
            const connectionId = connectionRouteId(route.target);
            const removed = await closeComputer({ environmentId, connectionId });
            if (prefix && connectionId.startsWith(prefix)) {
              await bridge.close(connectionId.slice(prefix.length));
            }
            if (removed._tag === "Failure") throw squashAtomCommandFailure(removed);
          }),
        );
      }
      return true;
    };
    const disconnected = await disconnect()
      .catch((error: unknown) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: messages(msg("Could not disconnect server")),
            description:
              (managedRoutes.length ? null : thrownErrorMessage(error, messages)) ??
              messages(msg("Failed to disconnect.")),
          }),
        );
        return false;
      })
      .finally(() => setDisconnectingEnvironment(false));
    if (!disconnected) return;
    // The disconnect can outlast the user's stay on this thread; leave wherever they went since.
    // A thread pop-out is off the route, which shows another thread in the main window.
    if (!onRoute || router.latestLocation.pathname !== pathname) return;
    void navigate({ to: "/", replace: true });
  };
  const handleDisconnectActiveEnvironmentStable = useStableCallback(
    handleDisconnectActiveEnvironment,
  );
  const autoBalanceUpdateBanner = useAutoBalanceUpdateBanner(autoUpdateEnvironments);
  const versionMismatch = resolveServerConfigVersionMismatch(serverConfig, messages);
  const versionMismatchServerName =
    hasMultipleRegisteredEnvironments && activeThreadEnvironmentId !== null
      ? (activeEnvironment?.label ?? serverConfig?.environment.label ?? activeThreadEnvironmentId)
      : null;
  const versionMismatchServerLabel =
    versionMismatchServerName !== null
      ? gt`${{ environment: versionMismatchServerName }} server`
      : gt({ context: "noun, the T3 Code server" })`server`;
  const serverUpdateEnvironmentId = activeThreadEnvironmentId;
  const versionMismatchSelfUpdate = resolveServerSelfUpdateCapability(serverConfig);
  const versionMismatchInstallation = serverConfig?.environment.capabilities.serverInstallation;
  const versionMismatchDesktopAppUpdate = supportsDesktopAppUpdate(serverConfig);
  const serverUpdateState = useAtomValue(
    serverEnvironment.updateStateAtom(serverUpdateEnvironmentId),
  );
  const [dismissedServerUpdateState, setDismissedServerUpdateState] = useState<
    typeof serverUpdateState | null
  >(null);
  const serverUpdateFailureDismissed =
    serverUpdateState === dismissedServerUpdateState ||
    isServerUpdateFailureDismissed(serverUpdateState);
  return (() => {
    const items: ComposerBannerStackItem[] = [];
    const updateRunning = serverUpdateState.status === "running";
    const unavailableConnection = activeEnvironmentUnavailableState?.connection ?? null;
    const disconnectAction =
      canDisconnectActiveEnvironment && activeEnvironmentUnavailableState ? (
        <Button
          size="xs"
          variant="ghost"
          disabled={disconnectingEnvironment || openingComputer || retryingEnvironment}
          title={
            managedRoutes.length
              ? gt`Disconnect`
              : gt`Hide this server's threads. Switch it on again in Environments.`
          }
          onClick={() =>
            void handleDisconnectActiveEnvironmentStable(
              activeEnvironmentUnavailableState.environmentId,
            )
          }
        >
          {t("environment.disconnect")}
        </Button>
      ) : undefined;
    const environmentReconnecting =
      unavailableConnection !== null &&
      (unavailableConnection.phase === "connecting" ||
        unavailableConnection.phase === "reconnecting");
    const environmentAttempting =
      openingComputer ||
      retryingEnvironment ||
      isEnvironmentConnectionAttempting(unavailableConnection);
    const awaitingApproval = unavailableConnection?.awaitingApproval === true;
    const signInMissing = unavailableConnection?.signInMissing === true;
    const suppressUnavailableBanner =
      environmentReconnecting &&
      !awaitingApproval &&
      (updateRunning || !reconnectWarningGraceElapsed);
    const showUnavailableBanner =
      activeEnvironmentUnavailableState !== null &&
      unavailableConnection !== null &&
      !suppressUnavailableBanner;
    if (showUnavailableBanner) {
      items.push({
        id: `environment-unavailable:${activeEnvironmentUnavailableState.environmentId}`,
        variant: unavailableConnection.phase === "error" ? "error" : "warning",
        group: "environment",
        icon: <WifiOffIcon />,
        title: awaitingApproval
          ? gt`${{ environment: activeEnvironmentUnavailableState.label }} is waiting to approve this device`
          : signInMissing
            ? gt`T3 Connect sign-in did not load`
            : environmentReconnecting
              ? environmentAttempting
                ? gt`${{ environment: activeEnvironmentUnavailableState.label }} is reconnecting`
                : gt`Waiting to reconnect ${{ environment: activeEnvironmentUnavailableState.label }}`
              : gt`${{ environment: activeEnvironmentUnavailableState.label }} is offline`,
        description: awaitingApproval ? (
          (unavailableConnection.error ?? undefined)
        ) : managedRoutes.length ? undefined : signInMissing ? (
          gt`Reload to reconnect ${{ environment: activeEnvironmentUnavailableState.label }}.`
        ) : activeEnvironment ? (
          <ConnectionDiagnosisHeadline environment={activeEnvironment} />
        ) : undefined,
        // Actions are right-aligned, so the retry button stays last and stays mounted: Disconnect
        // appearing later or an attempt starting must never slide Disconnect under the cursor.
        actions: signInMissing ? (
          <>
            {disconnectAction}
            <Button size="xs" variant="ghost" onClick={retryClerkLoad}>
              {gt`Reload`}
            </Button>
          </>
        ) : (
          <EnvironmentReconnectActions
            phase={unavailableConnection.phase}
            attempting={isEnvironmentConnectionAttempting(unavailableConnection)}
            retrying={openingComputer || retryingEnvironment}
            disconnecting={disconnectingEnvironment}
            disconnectAction={disconnectAction}
            onRetry={() =>
              void handleReconnectActiveEnvironmentStable(
                activeEnvironmentUnavailableState.environmentId,
              )
            }
          />
        ),
      });
    }
    // An available update is offered by the sidebar's update pill; the composer only shows one
    // that is running or failed, since either explains what this thread's server is doing.
    if (
      !automaticEnvironment &&
      serverUpdateEnvironmentId &&
      serverUpdateState.status !== "idle" &&
      !serverUpdateFailureDismissed
    ) {
      const updateFailed = serverUpdateState.status === "failed";
      items.push({
        id: `server-version:${serverUpdateEnvironmentId}`,
        variant: updateFailed ? "error" : "default",
        group: "environment",
        icon: <ComposerServerUpdateIcon status={serverUpdateState.status} />,
        title:
          versionMismatchServerName !== null
            ? updateFailed
              ? gt`Could not update ${{ environment: versionMismatchServerName }} server`
              : gt`Updating ${{ environment: versionMismatchServerName }} server`
            : updateFailed
              ? gt`Could not update server`
              : gt`Updating server`,
        description:
          serverUpdateState.status === "failed" ? (
            <ServerUpdateErrorText message={serverUpdateFailureText(serverUpdateState, messages)} />
          ) : (
            serverUpdateStageLabel(serverUpdateState.stage, t)
          ),
        actions: !updateFailed ? (
          disconnectAction
        ) : !versionMismatch ||
          (versionMismatchSelfUpdate === "desktop-managed" &&
            !versionMismatchDesktopAppUpdate) ? undefined : (
          <ServerUpdateAction
            environmentId={serverUpdateEnvironmentId}
            serverLabel={versionMismatchServerLabel}
            selfUpdate={versionMismatchSelfUpdate}
            installation={versionMismatchInstallation}
            desktopAppUpdate={versionMismatchDesktopAppUpdate}
            targetVersion={versionMismatch.clientVersion}
            label={t("pullRequest.flow.retry")}
            variant="ghost"
          />
        ),
        ...(updateFailed
          ? {
              dismissLabel: gt`Dismiss update notice`,
              onDismiss: () => {
                dismissServerUpdateFailure(serverUpdateState);
                setDismissedServerUpdateState(serverUpdateState);
              },
            }
          : {}),
      });
    }
    if (autoBalanceUpdateBanner) items.push(autoBalanceUpdateBanner);
    return items;
  })() as ComposerBannerStackItem[];
}
