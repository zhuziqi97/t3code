import { useIsFocused } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Linking } from "react-native";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { formatConveneTimestamp } from "../convene/formatConveneTimestamp";
import { ConveneSettingsRow } from "../settings/components/ConveneSettingsRow";
import { withConvenePlatformAccess } from "./conveneAccount";
import type { SavedConveneAccount } from "./conveneAccountStorage";
import { isConveneHttpError } from "./conveneAccess";
import { readBackgroundPushSelection, convenePushAvailable, syncConvenePush } from "./convenePush";
import { backgroundPush } from "./conveneBackgroundPushNative";
import { readConvenePushStatus, type ConvenePushStatus } from "./convenePushStatus";

export function ConvenePushDiagnostics({
  account,
  permission,
}: {
  readonly account: SavedConveneAccount;
  readonly permission: "allowed" | "blocked" | "pending" | undefined;
}) {
  const gt = useGT();
  const focused = useIsFocused();
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <ConveneSettingsRow
        label={gt`Push diagnostics`}
        expanded={expanded}
        divider
        onPress={() => setExpanded(!expanded)}
      />
      {expanded && focused && <PushStatusRows account={account} permission={permission} />}
    </>
  );
}

function PushStatusRows({
  account,
  permission,
}: {
  readonly account: SavedConveneAccount;
  readonly permission: "allowed" | "blocked" | "pending" | undefined;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const [result, setResult] = useState<ConvenePushStatus | "unsupported" | "failed">();
  const [registering, setRegistering] = useState(false);
  const [registrationFailed, setRegistrationFailed] = useState(false);
  const registrationPending = useRef(false);
  const request = useRef(0);
  const [background, setBackground] =
    useState<Awaited<ReturnType<typeof readBackgroundPushSelection>>>(null);
  const [nativeStatus, setNativeStatus] =
    useState<Awaited<ReturnType<NonNullable<typeof backgroundPush>["status"]>>>();
  const [channelError, setChannelError] = useState(false);
  const reload = useCallback(() => {
    const id = ++request.current;
    void Promise.all([readBackgroundPushSelection(account), backgroundPush?.status()]).then(
      ([selection, local]) => {
        if (id === request.current) {
          setBackground(selection);
          setNativeStatus(local);
        }
      },
      () => {},
    );
    void withConvenePlatformAccess(account, readConvenePushStatus).then(
      (status) => {
        if (id === request.current) setResult(status);
      },
      (error: unknown) => {
        if (id === request.current)
          setResult(isConveneHttpError(error) && error.status === 404 ? "unsupported" : "failed");
      },
    );
  }, [account]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch this device's status when diagnostics are opened or the app resumes.
  useEffect(() => {
    reload();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") reload();
    });
    return () => {
      request.current++;
      subscription.remove();
    };
  }, [reload]);

  async function retryRegistration() {
    if (registrationPending.current) return;
    registrationPending.current = true;
    setRegistering(true);
    setRegistrationFailed(false);
    const registration = await syncConvenePush(
      account,
      gt`Convene notifications`,
      "register",
    ).catch(() => null);
    setRegistrationFailed(registration === null);
    registrationPending.current = false;
    setRegistering(false);
    reload();
  }

  async function changeChannel(choice: "centrifugo" | "timpush" | "rotate" | "stop") {
    if (registrationPending.current) return;
    registrationPending.current = true;
    setRegistering(true);
    setChannelError(false);
    try {
      const result = await syncConvenePush(
        account,
        gt`Convene notifications`,
        choice === "stop" ? "unregister" : "register",
        undefined,
        choice === "stop" ? undefined : choice,
      );
      if (!result && choice !== "stop") setChannelError(true);
    } catch {
      setChannelError(true);
    } finally {
      registrationPending.current = false;
      setRegistering(false);
      reload();
    }
  }

  const unknown = gt`Unknown`;
  const displayTime = (value: string | null) =>
    value !== null && Number.isFinite(Date.parse(value))
      ? formatConveneTimestamp(value, locale)
      : unknown;
  const status = typeof result === "object" ? result : undefined;
  const providerLabel =
    status?.provider === "timpush"
      ? "TIMPush"
      : status?.provider === "apns"
        ? "APNs"
        : status?.provider === "centrifugo"
          ? "Centrifugo"
          : unknown;
  const selectedProvider = background?.selected ? "Centrifugo" : "TIMPush";
  const delivery = status?.last_delivery;
  const deliveryLabel =
    delivery?.status === "accepted"
      ? gt`Accepted by the push service`
      : delivery?.status === "retrying"
        ? gt`Waiting for delivery retry`
        : delivery?.status === "failed"
          ? gt`Delivery failed`
          : delivery?.status === "token_invalid"
            ? gt`Device registration expired`
            : null;
  const canRegister =
    convenePushAvailable &&
    !account.pushDisabled &&
    permission === "allowed" &&
    status?.provider_configured !== false &&
    (status?.binding === "unbound" || delivery?.status === "token_invalid");

  return (
    <>
      {!convenePushAvailable && (
        <ConveneSettingsRow label={gt`This build has no push channel.`} divider />
      )}
      {status ? (
        <>
          <ConveneSettingsRow label={gt`Push service`} detail={providerLabel} divider />
          <ConveneSettingsRow
            label={gt`Device binding`}
            detail={status.binding === "bound" ? gt`Bound` : gt`Unbound`}
            divider
          />
          <ConveneSettingsRow
            label={gt`Platform push configuration`}
            detail={
              status.provider_configured === null
                ? unknown
                : status.provider_configured
                  ? gt`Configured`
                  : gt`Not configured`
            }
            divider
          />
          <ConveneSettingsRow
            label={gt`Last registration`}
            detail={displayTime(status.last_registration_at)}
            divider
          />
          <ConveneSettingsRow
            label={gt`Last delivery attempt`}
            description={
              delivery?.status === "accepted"
                ? gt`The push service accepted the message. Check your phone to confirm it appeared.`
                : (deliveryLabel ?? undefined)
            }
            detail={deliveryLabel === null ? unknown : displayTime(delivery?.at ?? null)}
            divider
          />
        </>
      ) : (
        <ConveneSettingsRow
          label={
            result === "unsupported"
              ? gt`This platform does not provide push diagnostics.`
              : result === "failed"
                ? gt`Could not load push diagnostics.`
                : gt`Loading push diagnostics…`
          }
          divider
        />
      )}
      {convenePushAvailable && permission === "blocked" && (
        <ConveneSettingsRow
          label={gt`Open system notification settings`}
          onPress={() => void Linking.openSettings().catch(() => {})}
          divider
        />
      )}
      {canRegister && (
        <ConveneSettingsRow
          label={gt`Retry device registration`}
          disabled={registering}
          description={
            registrationFailed ? gt`Could not register this phone. Try again.` : undefined
          }
          onPress={() => void retryRegistration()}
          divider
        />
      )}
      {background && !background.supported && (
        <ConveneSettingsRow label={gt`Built-in push requires Android 8 or later.`} divider />
      )}
      {background?.supported && (
        <>
          <ConveneSettingsRow
            label={gt`Android notification channel`}
            detail={selectedProvider}
            description={
              background.vendorPreferred ? gt`TIMPush is recommended on Huawei phones.` : undefined
            }
            divider
          />
          <ConveneSettingsRow
            label={background.selected ? gt`Restart built-in push` : gt`Enable built-in push`}
            disabled={registering}
            onPress={() => void changeChannel("centrifugo")}
            description={
              channelError ? gt`Could not change the push channel. Try again.` : undefined
            }
            divider
          />
          {background.selected && (
            <>
              <ConveneSettingsRow
                label={gt`Background connection`}
                detail={
                  nativeStatus?.state === "connected"
                    ? gt`Connected`
                    : nativeStatus?.state === "connecting"
                      ? gt`Reconnecting`
                      : nativeStatus?.state === "revoked" || nativeStatus?.state === "changed"
                        ? gt`Binding ended`
                        : gt`Stopped`
                }
                description={
                  nativeStatus?.gap
                    ? gt`Some notifications may have been missed. Check your conversations and inbox.`
                    : undefined
                }
                divider
              />
              <ConveneSettingsRow
                label={gt`Android battery settings`}
                detail={
                  nativeStatus?.batteryUnrestricted ? gt`Unrestricted` : gt`Managed by Android`
                }
                description={gt`Built-in push shows a persistent notification. You can allow background activity and, where available, auto-start in system settings. Reopen the app after a force stop or restart to resume.`}
                onPress={() =>
                  void backgroundPush?.openBatterySettings().catch(() => Linking.openSettings())
                }
                divider
              />
              <ConveneSettingsRow
                label={gt`Switch to TIMPush`}
                disabled={registering}
                onPress={() => void changeChannel("timpush")}
                divider
              />
              <ConveneSettingsRow
                label={gt`Stop built-in push`}
                disabled={registering}
                onPress={() => void changeChannel("stop")}
                divider
              />
              <ConveneSettingsRow
                label={gt`Replace built-in push binding`}
                disabled={registering}
                onPress={() => void changeChannel("rotate")}
                divider
              />
            </>
          )}
        </>
      )}
      {result !== "unsupported" && (
        <ConveneSettingsRow
          label={gt`Refresh push diagnostics`}
          disabled={result === undefined || registering}
          onPress={() => {
            setResult(undefined);
            reload();
          }}
          directAction
        />
      )}
    </>
  );
}
