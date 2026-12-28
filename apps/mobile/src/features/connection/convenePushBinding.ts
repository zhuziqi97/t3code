import { parseConveneMobileIssueUri } from "@t3tools/contracts/conveneMobile";
import * as Schema from "effect/Schema";
import type { createConveneAccess } from "./conveneAccess";
import { conveneApi, type LockScreenDetail } from "./conveneAccountApi";
import { platformAccountKey, type SavedConveneAccount } from "./conveneAccountStorage";

const Notification = Schema.Union([
  Schema.Struct({
    kind: Schema.Literals([
      "issue_mentioned",
      "issue_commented",
      "issue_status_changed",
      "issue_assigned",
    ]),
    device_id: Schema.String,
    resource_uri: Schema.String,
    activity_id: Schema.optionalKey(Schema.NonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literals(["approval_required", "user_input_required", "task_completed"]),
    device_id: Schema.String,
    runner_id: Schema.NonEmptyString,
    thread_id: Schema.NonEmptyString,
  }),
]);
const isConveneNotification = Schema.is(Notification);
export type ConvenePushKind = typeof Notification.Type.kind;
export type ConvenePushPreferenceChange = { readonly disabled: readonly string[] } & (
  | { readonly kind: ConvenePushKind }
  | { readonly lockScreenDetail: LockScreenDetail }
);

export type ConvenePushSelection = {
  installation: string;
  account?: string;
  vendorAccount?: string;
  generation?: string;
  pending?: "bind" | "clear";
  replacing?: string;
};

export function describeConvenePushSelection(
  selection: ConvenePushSelection,
  accountKey: string,
  supported: boolean,
  vendorPreferred: boolean,
) {
  const selected = selection.account === accountKey;
  return {
    supported,
    selected,
    vendorPreferred,
    needsSetup: selected
      ? selection.pending === "bind"
      : supported && !vendorPreferred && selection.vendorAccount !== accountKey,
  };
}

export function convenePushTarget(account: SavedConveneAccount | null, payload: unknown) {
  if (
    !isConveneNotification(payload) ||
    !account ||
    account.pushDisabled ||
    payload.device_id !== account.identity.device_id
  )
    return null;
  const accountKey = platformAccountKey(account);
  if ("resource_uri" in payload) {
    if (!account.platformData || !parseConveneMobileIssueUri(payload.resource_uri)) return null;
    return {
      name: "ConveneIssue",
      params: {
        resourceUri: payload.resource_uri,
        accountKey,
        ...(payload.activity_id ? { mentionActivityId: payload.activity_id } : {}),
      },
    } as const;
  }
  return {
    name: "ConveneHandoff",
    params: {
      platform: account.base,
      runnerId: payload.runner_id,
      threadId: payload.thread_id,
      accountKey,
    },
  } as const;
}

export function createConvenePushBinding({
  provider,
  currentConveneAccount,
  setConvenePushDisabled,
  withConvenePlatformAccess,
  registrationId,
  unregister,
}: {
  provider: "timpush" | "apns" | null;
  currentConveneAccount: () => Promise<SavedConveneAccount | null>;
  setConvenePushDisabled: (account: SavedConveneAccount, disabled: boolean) => Promise<void>;
  withConvenePlatformAccess: ReturnType<typeof createConveneAccess>["withConvenePlatformAccess"];
  registrationId: (channel: string, manual: boolean, token?: string) => Promise<string | null>;
  unregister: (manual: boolean) => Promise<void>;
}) {
  let bound: { identity: SavedConveneAccount["identity"]; id: string | null } | undefined;
  let operations = Promise.resolve();
  // Keep provider operations and binding writes ordered, outside the account/relay refresh queue.
  function syncConvenePush(
    account: SavedConveneAccount | null,
    channel: string,
    action: "auto" | "register" | "unregister" = "auto",
    token?: string,
  ) {
    const operation = operations.then(async () => {
      const current = await currentConveneAccount();
      if (account?.identity !== current?.identity) throw new Error("Convene account changed.");
      if (!provider || (!current && action === "auto")) return null;
      const disabled =
        action === "unregister" || (action === "auto" && current?.pushDisabled === true);
      if (current && action === "unregister" && !current.pushDisabled) {
        await setConvenePushDisabled(current, true);
      }
      const id = disabled ? null : await registrationId(channel, action === "register", token);
      if (
        current &&
        (action !== "auto" || bound?.identity !== current.identity || bound.id !== id)
      ) {
        await withConvenePlatformAccess(current, (base, bearer) =>
          conveneApi(base).push(
            bearer,
            id === null
              ? null
              : {
                  provider,
                  registration_id: id,
                },
          ),
        );
        if (action === "register" && current.pushDisabled && id !== null) {
          await setConvenePushDisabled(current, false);
        }
        bound = { identity: current.identity, id };
      }
      if (disabled) await unregister(action === "unregister");
      return id;
    });
    operations = operation.then(
      () => {},
      () => {},
    );
    return operation;
  }

  // A reopened screen must read after any outstanding replacement, never a stale default.
  let preferences = Promise.resolve();
  function pushPreferences(account: SavedConveneAccount, change?: ConvenePushPreferenceChange) {
    const operation = preferences.then(() =>
      withConvenePlatformAccess(account, (base, token) => {
        const next =
          change &&
          ("kind" in change
            ? {
                disabled_kinds: change.disabled.includes(change.kind)
                  ? change.disabled.filter((kind) => kind !== change.kind)
                  : [...change.disabled, change.kind],
              }
            : { disabled_kinds: change.disabled, lock_screen_detail: change.lockScreenDetail });
        return conveneApi(base).pushPreferences(token, next);
      }),
    );
    preferences = operation.then(
      () => {},
      () => {},
    );
    return operation;
  }

  return {
    pushPreferences,
    syncConvenePush,
    useIdentity(identity: SavedConveneAccount["identity"] | undefined) {
      if (bound?.identity !== identity) bound = undefined;
    },
  };
}
