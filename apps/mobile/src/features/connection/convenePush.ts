import { StackActions } from "@react-navigation/native";
import {
  createConvenePushBinding,
  convenePushTarget,
  describeConvenePushSelection,
  type ConvenePushSelection,
} from "./convenePushBinding";
import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";
import * as Network from "expo-network";
import * as Notifications from "expo-notifications";
import { AppState, Linking, NativeModules, Platform } from "react-native";

import { rootNavigationRef, whenRootNavigationReady } from "../../lib/rootNavigation";
import {
  currentConveneAccount,
  refreshConveneInboxSummary,
  refreshConvene,
  setConvenePushDisabled,
  withConvenePlatformAccess,
} from "./conveneAccount";
import { platformAccountKey, type SavedConveneAccount } from "./conveneAccountStorage";
import { uuidv4 } from "../../lib/uuid";
import { backgroundPush } from "./conveneBackgroundPushNative";
import { bindCentrifugo, clearCentrifugo } from "./conveneCentrifugoApi";
import { conveneApi } from "./conveneAccountApi";
import { isConveneHttpError } from "./conveneAccess";

interface AndroidTimPush {
  register(): Promise<string>;
  unregister(): Promise<void>;
  readLastClick(): Promise<string | null>;
  takePendingClick(): Promise<string | null>;
}

export const timPush = NativeModules.ConveneTimPush as AndroidTimPush | undefined;
export const convenePushAvailable =
  Platform.OS === "ios"
    ? Constants.expoConfig?.extra?.iosPersonalTeamBuild !== true
    : Boolean(timPush);

function openNotification(payload: unknown) {
  whenRootNavigationReady(() => {
    void currentConveneAccount().then((account) => {
      const target = convenePushTarget(account, payload);
      if (target) rootNavigationRef.dispatch(StackActions.push(target.name, target.params));
    });
  });
}

export function handleConvenePush(request: Notifications.NotificationRequest) {
  // Direct APNs puts custom keys beside aps, not in Expo's body dictionary.
  const { trigger } = request;
  const payload =
    trigger && "type" in trigger && trigger.type === "push" ? trigger.payload : undefined;
  const notification = payload?.convene ?? request.content.data?.convene;
  if (notification === undefined) return false;
  openNotification(notification);
  return true;
}

async function takeTimPushClick() {
  try {
    const ext = await timPush?.takePendingClick();
    if (ext) openNotification(JSON.parse(ext));
  } catch {
    console.warn("Could not read the Convene notification tap.");
  }
}

let androidId: string | undefined;

// APNs can leave registration pending while offline. Don't strand a later opt-out behind it.
async function providerResult<T>(operation: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Push provider timed out.")), 15_000);
  });
  try {
    return await Promise.race([operation, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function registrationId(channel: string, manual: boolean, token?: string) {
  if (timPush) {
    const settings = await Notifications.setNotificationChannelAsync("convene", {
      name: channel,
      importance: Notifications.AndroidImportance.HIGH,
    });
    if (settings?.importance === Notifications.AndroidImportance.NONE) return null;
  }
  let permission = await Notifications.getPermissionsAsync();
  if (
    !permission.granted &&
    (manual || permission.status === Notifications.PermissionStatus.UNDETERMINED)
  ) {
    permission = await Notifications.requestPermissionsAsync();
  }
  if (!permission.granted) return null;
  if (timPush) {
    if (!androidId || manual) androidId = await providerResult(timPush.register());
    return androidId;
  }
  if (token) return token;
  const apns = await providerResult(Notifications.getDevicePushTokenAsync());
  if (apns.type !== "ios" || typeof apns.data !== "string" || !apns.data) {
    throw new Error("APNs did not return an iOS device token.");
  }
  return apns.data;
}

const binding = createConvenePushBinding({
  provider: convenePushAvailable ? (timPush ? "timpush" : "apns") : null,
  currentConveneAccount,
  setConvenePushDisabled,
  withConvenePlatformAccess,
  registrationId,
  async unregister(manual) {
    if (timPush && (manual || androidId)) {
      await providerResult(timPush.unregister());
      androidId = undefined;
    }
  },
});
export const { pushPreferences } = binding;

const backgroundKey = "c3code.convene.background-push";
let androidOperations = Promise.resolve();
let selectionRevision = 0;

async function readSelection(): Promise<ConvenePushSelection> {
  const saved = await SecureStore.getItemAsync(backgroundKey);
  return saved ? JSON.parse(saved) : { installation: uuidv4() };
}

function saveSelection(selection: ConvenePushSelection) {
  return SecureStore.setItemAsync(backgroundKey, JSON.stringify(selection));
}

function serializePush<T>(run: () => Promise<T>) {
  const next = androidOperations.then(run);
  androidOperations = next.then(
    () => {},
    () => {},
  );
  return next;
}

async function describeBackgroundSelection(
  native: NonNullable<typeof backgroundPush>,
  selection: ConvenePushSelection,
  accountKey: string,
) {
  return describeConvenePushSelection(
    selection,
    accountKey,
    await native.supported(),
    await native.prefersVendor(),
  );
}

export async function readBackgroundPushSelection(account: SavedConveneAccount) {
  if (!backgroundPush) return null;
  return describeBackgroundSelection(
    backgroundPush,
    await readSelection(),
    platformAccountKey(account),
  );
}

async function refreshBackgroundInbox(account: SavedConveneAccount, revision: number) {
  const refreshed = account.platformData ? await refreshConveneInboxSummary(true) : null;
  if (
    (!account.platformData || refreshed) &&
    revision === selectionRevision &&
    (await currentConveneAccount())?.identity === account.identity
  ) {
    backgroundPush?.markGapRefreshRequested();
  }
}

async function syncBackground(
  account: SavedConveneAccount,
  channel: string,
  selection: ConvenePushSelection,
  revision: number,
  explicit: boolean,
  rotate: boolean,
) {
  if (!backgroundPush || !(await backgroundPush.supported())) return null;
  const local = await backgroundPush.status();
  if (!explicit) {
    if (selection.pending || !selection.generation || account.pushDisabled) return null;
    if (!local.notificationsAllowed) {
      await backgroundPush.stop();
      return null;
    }
    if (local.gapRefreshPending && local.state !== "stopped") {
      await refreshBackgroundInbox(account, revision);
    }
    if (local.state === "revoked") {
      await refreshConvene();
      return null;
    }
    if (local.state !== "stopped") return null;
  }
  const permission = await Notifications.setNotificationChannelAsync("convene", {
    name: channel,
    importance: Notifications.AndroidImportance.HIGH,
  });
  if (permission?.importance === Notifications.AndroidImportance.NONE) return null;
  const currentPermission = await Notifications.getPermissionsAsync();
  if (
    !currentPermission.granted &&
    (!explicit || !(await Notifications.requestPermissionsAsync()).granted)
  )
    return null;
  if (revision !== selectionRevision) return null;
  const replacing = selection.replacing ?? (rotate ? selection.generation : undefined);
  const request = replacing
    ? { replace_generation: replacing }
    : selection.generation
      ? { expected_generation: selection.generation }
      : {};
  if (explicit && (!selection.generation || replacing)) {
    await saveSelection({
      installation: selection.installation,
      account: platformAccountKey(account),
      pending: "bind",
      ...(replacing ? { replacing } : {}),
    });
  }
  if (revision !== selectionRevision) return null;
  const grant = await withConvenePlatformAccess(account, (base, token) =>
    bindCentrifugo(base, token, { installation_id: selection.installation, ...request }),
  );
  if (grant.device_id !== account.identity.device_id) throw new Error("Unexpected push device.");
  await saveSelection({
    installation: selection.installation,
    account: platformAccountKey(account),
    generation: grant.binding_generation,
  });
  if (
    revision !== selectionRevision ||
    (await currentConveneAccount())?.identity !== account.identity
  )
    return null;
  if (account.pushDisabled) await setConvenePushDisabled(account, false);
  if (
    revision !== selectionRevision ||
    (await currentConveneAccount())?.identity !== account.identity
  )
    return null;
  await backgroundPush.start(
    account.base,
    account.refreshToken,
    selection.installation,
    grant.device_id,
    grant.binding_generation,
    grant.url,
    grant.credential,
    grant.expires_at,
    channel,
    channel,
    selection.generation === grant.binding_generation,
  );
  if (selection.generation === grant.binding_generation) {
    await refreshBackgroundInbox(account, revision);
  }
  return "centrifugo";
}

export function syncConvenePush(
  account: SavedConveneAccount | null,
  channel: string,
  action: "auto" | "register" | "unregister" = "auto",
  token?: string,
  choice?: "centrifugo" | "timpush" | "rotate",
) {
  const native = backgroundPush;
  if (!native || !account) return binding.syncConvenePush(account, channel, action, token);
  const revision = action === "auto" ? selectionRevision : ++selectionRevision;
  return serializePush(async () => {
    if (
      revision !== selectionRevision ||
      (await currentConveneAccount())?.identity !== account.identity
    )
      return null;
    const saved = await readSelection();
    const accountKey = platformAccountKey(account);
    const selected = saved.account === accountKey;
    if (selected && (action === "unregister" || choice === "timpush")) {
      await native.stop();
      await saveSelection({ ...saved, pending: "clear" });
      try {
        await withConvenePlatformAccess(account, (base, bearer) =>
          saved.generation
            ? clearCentrifugo(base, bearer, saved.generation)
            : conveneApi(base).push(bearer, null),
        );
      } catch (error) {
        if (!isConveneHttpError(error) || error.status !== 503 || !saved.generation) throw error;
        // A generation-scoped clear can return 503 after disassociating the binding.
        if (choice !== "timpush") throw error;
      }
      await saveSelection({ installation: saved.installation });
      if (action === "unregister") {
        await setConvenePushDisabled(account, true);
        return null;
      }
    }
    if (choice !== "timpush" && (selected || choice === "centrifugo" || choice === "rotate")) {
      if (saved.pending === "clear")
        throw new Error("Finish stopping background notifications first.");
      if (choice === "rotate") await native.stop();
      return syncBackground(
        account,
        channel,
        selected ? saved : { installation: saved.installation },
        revision,
        action !== "auto",
        choice === "rotate",
      );
    }
    if (
      action !== "unregister" &&
      choice !== "timpush" &&
      (await describeBackgroundSelection(native, saved, accountKey)).needsSetup
    ) {
      return null;
    }
    const registration = await binding.syncConvenePush(account, channel, action, token);
    if (choice === "timpush" && registration) {
      await saveSelection({ installation: saved.installation, vendorAccount: accountKey });
    }
    return registration;
  });
}

async function takeBackgroundClick() {
  const raw = await backgroundPush?.takePendingClick();
  if (!raw) return;
  const account = await currentConveneAccount();
  const selection = await readSelection();
  const payload = JSON.parse(raw);
  if (
    account &&
    selection.account === platformAccountKey(account) &&
    selection.generation === payload.binding_generation &&
    Date.parse(payload.expires_at) > Date.now()
  )
    openNotification(payload);
}

export function startConvenePush(
  channel: string,
  identity: SavedConveneAccount["identity"] | undefined,
) {
  binding.useIdentity(identity);
  if (!convenePushAvailable) return;
  const refresh = (token?: string) => {
    if (!identity || AppState.currentState !== "active") return;
    void currentConveneAccount()
      .then((account) => {
        if (account?.identity !== identity) return;
        return syncConvenePush(account, channel, "auto", token);
      })
      .catch(() => console.warn("Could not synchronize Convene notifications."));
  };
  const foreground = AppState.addEventListener("change", (state) => {
    if (state === "active" && timPush) void takeTimPushClick();
    if (state === "active" && backgroundPush) void takeBackgroundClick().catch(() => {});
    refresh();
  });
  const network = Network.addNetworkStateListener((state) => {
    if (state.isConnected) refresh();
  });
  const tokens =
    Platform.OS === "ios"
      ? Notifications.addPushTokenListener((token) => {
          if (token.type === "ios" && typeof token.data === "string" && token.data)
            refresh(token.data);
        })
      : undefined;
  const links = timPush
    ? Linking.addEventListener("url", ({ url }) => {
        if (url === "t3code-convene://") {
          void takeTimPushClick();
          void takeBackgroundClick().catch(() => {});
        }
      })
    : undefined;
  if (timPush) void takeTimPushClick();
  void takeBackgroundClick().catch(() => {});
  refresh();
  return () => {
    foreground.remove();
    network.remove();
    tokens?.remove();
    links?.remove();
  };
}
