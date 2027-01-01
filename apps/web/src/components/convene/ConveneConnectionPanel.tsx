import { type ConvenePairing, type ConveneStatus } from "@t3tools/contracts/convene";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg, useGT } from "gt-react";
import { useTranslate } from "../../i18n";
import { useAtomValue } from "@effect/atom-react";

import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useEffectEvent, useId, useState } from "react";
import { CopyIcon, LoaderCircleIcon } from "lucide-react";
import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";

import { conveneEnvironment } from "../../state/convene";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Autocomplete,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteList,
  AutocompletePopup,
} from "../ui/autocomplete";
import { Label } from "../ui/label";
import { Alert, AlertDescription } from "../ui/alert";

export function useConveneStatus(environmentId: EnvironmentId) {
  return useAtomValue(conveneEnvironment.status({ environmentId, input: {} }));
}

type PanelProps = { environmentId: EnvironmentId; computerName?: string };
export function ConveneConnectionPanel(props: PanelProps) {
  return <ConveneConnectionPanelContent key={props.environmentId} {...props} />;
}

function ConveneConnectionPanelContent({ environmentId, computerName }: PanelProps) {
  const gt = useGT();
  const [removal, setRemoval] = useState<{
    operation: "disconnect" | "disconnect-local";
    runnerId: string | null;
    baseUrl: string | null;
  } | null>(null);
  const t = useTranslate();
  const urlId = useId();
  const result = useConveneStatus(environmentId);
  const subscribed = AsyncResult.isSuccess(result) ? result.value : null;
  const [receipt, setReceipt] = useState<{
    previous: ConveneStatus | null;
    status: ConveneStatus;
  } | null>(null);
  // A fresh snapshot wins even if another client unpaired while this one was offline.
  if (receipt && subscribed && subscribed !== receipt.previous) setReceipt(null);
  const status = receipt?.status ?? subscribed;
  const permitted = useAtomValue(conveneEnvironment.manage.permissionAtom(environmentId));
  const manage = useAtomCommand(conveneEnvironment.manage, { reportFailure: false });
  const platformUrls = status?.platformUrls ?? [];
  const [customBaseUrl, setBaseUrl] = useState<string | null>(null);
  const [addressDraft, setAddressDraft] = useState<string | null>(null);
  const baseUrl = customBaseUrl ?? platformUrls[0] ?? "";
  const [pairing, setPairing] = useState<{
    value: typeof ConvenePairing.Type;
    expiresAt: number;
    baseUrl: string;
  } | null>(null);
  const [expired, setExpired] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [disconnectFailed, setDisconnectFailed] = useState(false);
  const [copied, setCopied] = useState<"code" | "link" | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const paired = status?.runnerId !== null && status?.runnerId !== undefined;
  if (subscribed?.runnerId != null && pairing) setPairing(null);
  if (removal && (removal.runnerId !== status?.runnerId || removal.baseUrl !== status.baseUrl))
    setRemoval(null);
  if (status?.runnerId === null && addressDraft !== null) setAddressDraft(null);
  const connectionError = (
    cause: unknown,
    operation: Parameters<typeof manage>[0]["input"]["operation"],
  ) => {
    const code = typeof cause === "object" && cause !== null && "code" in cause ? cause.code : null;
    const httpStatus =
      typeof cause === "object" && cause !== null && "status" in cause ? cause.status : null;
    if (operation === "disconnect-local") return t("convene.connection.localDisconnectFailed");
    if (httpStatus === 401 || httpStatus === 403 || code === "RUNNER_CREDENTIAL_INVALID")
      return t("convene.connection.credentialRejected");
    if (code === "PLATFORM_UNAVAILABLE" || (typeof httpStatus === "number" && httpStatus >= 500))
      return t("convene.connection.platformUnavailable");
    return code === "INVALID_PLATFORM_URL"
      ? t("convene.connection.invalidUrl")
      : operation === "change-address"
        ? t("convene.connection.changeAddressFailed")
        : operation === "disconnect"
          ? t("convene.connection.disconnectFailed")
          : code === "RUNNER_PAIRING_EXPIRED" ||
              code === "RUNNER_PAIRING_INVALID" ||
              code === "RUNNER_PAIRING_CONSUMED"
            ? t("convene.connection.expired")
            : t("convene.connection.checkFailed");
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clipboard feedback owns a timer that must be cancelled when the feedback changes or unmounts.
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Pairing expiry follows the server deadline and cancels its timer on completion or unmount.
  useEffect(() => {
    if (!pairing || paired) return;
    const timer = window.setTimeout(
      () => setExpired(true),
      Math.max(0, pairing.expiresAt - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [pairing, paired]);
  const exchange = useEffectEvent((baseUrl: string, deviceCode: string) =>
    manage({ environmentId, input: { operation: "exchange", baseUrl, deviceCode } }),
  );
  const acceptExchange = useEffectEvent((status: ConveneStatus) => {
    if (subscribed?.runnerId == null) setReceipt({ previous: subscribed, status });
    setPairing(null);
  });
  const reportCheckFailure = useEffectEvent(() => setError(t("convene.connection.checkFailed")));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Server-directed pairing exchanges stop on cancellation, expiry, errors, or revoked permission.
  useEffect(() => {
    if (!pairing || paired || expired || error || !permitted) return;
    let cancelled = false;
    let timer: number;
    const poll = async () => {
      if (Date.now() >= pairing.expiresAt) {
        setExpired(true);
        return;
      }
      const response = await exchange(pairing.baseUrl, pairing.value.device_code);
      if (cancelled) return;
      if (response._tag === "Failure") {
        const cause = squashAtomCommandFailure(response);
        const code =
          typeof cause === "object" && cause !== null && "code" in cause ? cause.code : null;
        if (
          code === "RUNNER_PAIRING_EXPIRED" ||
          code === "RUNNER_PAIRING_INVALID" ||
          code === "RUNNER_PAIRING_CONSUMED"
        )
          setExpired(true);
        else reportCheckFailure();
        return;
      }
      if (response.value.type === "status") {
        acceptExchange(response.value.status);
        return;
      }
      timer = window.setTimeout(poll, pairing.value.interval * 1000);
    };
    timer = window.setTimeout(poll, pairing.value.interval * 1000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [pairing, paired, expired, error, permitted]);
  const copy = async (kind: "code" | "link") => {
    if (!pairing) return;
    setCopyError(null);
    try {
      const didCopy = await writeTextToClipboard(
        kind === "code" ? pairing.value.user_code : pairing.value.verification_uri,
        {
          target: kind,
          unavailableMessage: msg("Clipboard API is unavailable."),
          failureMessage: msg("Failed to copy to the clipboard."),
        },
      );
      if (didCopy) setCopied(kind);
      else setCopyError(t("convene.connection.copyFailed"));
    } catch {
      setCopyError(t("convene.connection.copyFailed"));
    }
  };
  const run = async (input: Parameters<typeof manage>[0]["input"]) => {
    if (busy || !permitted) return;
    setBusy(true);
    setError(null);
    const response = await manage({ environmentId, input });
    setBusy(false);
    if (response._tag === "Failure") {
      const cause = squashAtomCommandFailure(response);
      setError(connectionError(cause, input.operation));
      if (input.operation === "disconnect") setDisconnectFailed(true);
      return;
    }
    setDisconnectFailed(false);
    if (response.value.type === "pairing") {
      setPairing({
        value: response.value.pairing,
        expiresAt: Date.now() + response.value.pairing.expires_in * 1000,
        baseUrl,
      });
      setExpired(false);
      setCopied(null);
      setCopyError(null);
    } else if (response.value.type === "status") {
      setPairing(null);
      if (input.operation === "disconnect" || input.operation === "disconnect-local")
        setReceipt(null);
      if (input.operation === "change-address") setAddressDraft(null);
    }
  };
  const addressInput = (
    <div className="flex min-w-0 flex-1 flex-col gap-2">
      <Label htmlFor={urlId}>{t("convene.connection.url")}</Label>
      <Autocomplete
        items={platformUrls}
        mode="none"
        value={addressDraft ?? baseUrl}
        onValueChange={(value, details) => {
          if (details.reason === "escape-key") return;
          if (addressDraft !== null) setAddressDraft(value);
          else setBaseUrl(value);
        }}
        disabled={busy || !permitted}
      >
        <AutocompleteInput
          id={urlId}
          showTrigger
          placeholder="https://convene.example.com"
          onKeyDown={(event) => {
            // Enter selects a suggestion; connecting requires a separate submit.
            if (
              event.key === "Enter" &&
              event.currentTarget.getAttribute("aria-expanded") === "true"
            )
              event.preventDefault();
          }}
        />
        <AutocompletePopup>
          <AutocompleteList>
            {(url: string) => (
              <AutocompleteItem key={url} value={url}>
                {url}
              </AutocompleteItem>
            )}
          </AutocompleteList>
        </AutocompletePopup>
      </Autocomplete>
    </div>
  );
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="text-sm text-muted-foreground">{t("convene.connection.description")}</p>
        {status ? (
          <div
            className={
              status.phase === "unpaired"
                ? "min-w-0 space-y-1 text-xs text-muted-foreground"
                : "w-full space-y-1 text-sm"
            }
          >
            <p role="status">
              {status.phase === "online"
                ? t("convene.connection.online")
                : status.phase === "connecting"
                  ? t("convene.connection.connecting")
                  : status.phase === "offline"
                    ? t("convene.connection.offline")
                    : t("convene.connection.unpaired")}
            </p>
            {status.baseUrl && (
              <p className="break-all text-xs text-muted-foreground">{status.baseUrl}</p>
            )}
            {status.runnerId && (
              <p className="break-all text-xs text-muted-foreground">
                {t("convene.connection.clientId", { id: status.runnerId })}
              </p>
            )}
            {status.error && <p className="text-sm text-destructive">{status.error}</p>}
          </div>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            {result._tag === "Failure"
              ? t("convene.connection.unavailable")
              : t("convene.connection.loading")}
          </p>
        )}
      </div>
      {error && (
        <Alert variant="error">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {!permitted && (
        <p className="text-sm text-muted-foreground">{t("convene.connection.noPermission")}</p>
      )}
      {paired ? (
        removal ? (
          <div className="space-y-2" role="group" aria-label={gt`Confirm unpairing`}>
            <p className="wrap-anywhere text-sm font-medium">
              {removal.operation === "disconnect"
                ? gt`Unpair computer`
                : t("convene.connection.localDisconnect")}{" "}
              · {computerName || status?.runnerId}
            </p>
            {removal.operation === "disconnect" && (
              <p className="text-sm">{gt`Other devices will need this computer to be paired again before they can access it through Convene.`}</p>
            )}
            <p className="text-sm">{gt`This removes Convene project links and MCP configuration from this computer. Local projects and sessions are kept.`}</p>
            {removal.operation === "disconnect-local" && (
              <p className="text-sm">{t("convene.connection.localDisconnectDescription")}</p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" disabled={busy} onClick={() => setRemoval(null)}>
                {t("common.cancel")}
              </Button>
              <Button
                variant="destructive"
                disabled={busy || !permitted}
                onClick={() => {
                  setRemoval(null);
                  void run({ operation: removal.operation });
                }}
              >
                {removal.operation === "disconnect"
                  ? gt`Confirm unpairing`
                  : gt`Confirm local removal`}
              </Button>
            </div>
          </div>
        ) : addressDraft !== null ? (
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!addressDraft.trim()) return;
              void run({ operation: "change-address", baseUrl: addressDraft });
            }}
          >
            {addressInput}
            <div className="flex flex-wrap gap-2">
              <Button
                type="submit"
                disabled={
                  busy || !permitted || !addressDraft.trim() || addressDraft === status?.baseUrl
                }
              >
                {t(busy ? "common.saving" : "common.save")}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setAddressDraft(null);
                  setError(null);
                }}
              >
                {t("common.cancel")}
              </Button>
            </div>
          </form>
        ) : (
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">
              {gt`Pairing lets other devices access this computer through Convene.`} {computerName}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={busy || !permitted}
                onClick={() => {
                  setAddressDraft(status?.baseUrl ?? "");
                  setError(null);
                }}
              >
                {t("convene.connection.changeAddress")}
              </Button>
              <Button
                variant="outline"
                disabled={busy || !permitted}
                onClick={() => void run({ operation: "reconnect" })}
              >
                {t("convene.connection.reconnect")}
              </Button>
              <Button
                variant="outline"
                disabled={busy || !permitted}
                onClick={() =>
                  status &&
                  setRemoval({
                    operation: "disconnect",
                    runnerId: status.runnerId,
                    baseUrl: status.baseUrl,
                  })
                }
              >
                {gt`Unpair computer`}
              </Button>
            </div>
            {(status?.phase === "offline" || disconnectFailed) && (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">
                  {t("convene.connection.localDisconnectDescription")}
                </p>
                <Button
                  variant="outline"
                  disabled={busy || !permitted}
                  onClick={() =>
                    status &&
                    setRemoval({
                      operation: "disconnect-local",
                      runnerId: status.runnerId,
                      baseUrl: status.baseUrl,
                    })
                  }
                >
                  {t("convene.connection.localDisconnect")}
                </Button>
              </div>
            )}
          </div>
        )
      ) : pairing ? (
        <div className="space-y-3">
          <p className="text-sm">{t("convene.connection.approveCode")}</p>
          <div className="flex items-center gap-3 rounded-lg border bg-muted/30 p-3">
            <strong className="font-mono text-lg tracking-wide select-text">
              {pairing.value.user_code}
            </strong>
            <Button variant="outline" size="sm" onClick={() => void copy("code")}>
              <CopyIcon className="size-4" />
              {t(copied === "code" ? "convene.connection.copied" : "convene.connection.copyCode")}
            </Button>
          </div>
          {expired ? (
            <p role="alert" className="text-sm text-destructive">
              {t("convene.connection.expired")}
            </p>
          ) : (
            <>
              {!error && (
                <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                  <LoaderCircleIcon className="size-4 animate-spin" />
                  {t("convene.connection.waiting")}
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                {t("convene.connection.expiresAt", {
                  time: new Date(pairing.expiresAt).toLocaleTimeString(),
                })}
              </p>
            </>
          )}
          {copyError && (
            <p role="alert" className="text-sm text-destructive">
              {copyError}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {expired ? (
              <Button
                disabled={busy || !permitted}
                onClick={() => void run({ operation: "pair", baseUrl: pairing.baseUrl })}
              >
                {t("convene.connection.newCode")}
              </Button>
            ) : (
              <>
                <Button
                  onClick={() =>
                    window.open(pairing.value.verification_uri, "_blank", "noopener,noreferrer")
                  }
                >
                  {t("convene.connection.open")}
                </Button>
                <Button variant="outline" onClick={() => void copy("link")}>
                  <CopyIcon className="size-4" />
                  {t(
                    copied === "link" ? "convene.connection.copied" : "convene.connection.copyLink",
                  )}
                </Button>
                {error && (
                  <Button variant="outline" disabled={!permitted} onClick={() => setError(null)}>
                    {t("convene.connection.retryCheck")}
                  </Button>
                )}
              </>
            )}
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setPairing(null);
                setError(null);
                setCopyError(null);
              }}
            >
              {t("convene.connection.cancel")}
            </Button>
          </div>
        </div>
      ) : (
        <form
          className="flex flex-col gap-2 sm:flex-row sm:items-end"
          onSubmit={(event) => {
            event.preventDefault();
            void run({ operation: "pair", baseUrl });
          }}
        >
          {addressInput}
          <Button type="submit" disabled={busy || !baseUrl.trim() || !permitted || status === null}>
            {busy ? t("convene.connection.requesting") : t("convene.connection.connect")}
          </Button>
        </form>
      )}
    </div>
  );
}
