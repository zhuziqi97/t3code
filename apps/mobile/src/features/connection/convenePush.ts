import { StackActions } from "@react-navigation/native";
import { createConvenePushBinding, convenePushTarget } from "./convenePushBinding";
import Constants from "expo-constants";
import * as Network from "expo-network";
import * as Notifications from "expo-notifications";
import { AppState, Linking, NativeModules, Platform } from "react-native";

import { rootNavigationRef, whenRootNavigationReady } from "../../lib/rootNavigation";
import {
  currentConveneAccount,
  setConvenePushDisabled,
  withConvenePlatformAccess,
} from "./conveneAccount";
import type { SavedConveneAccount } from "./conveneAccountStorage";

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
export const { syncConvenePush, pushPreferences } = binding;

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
        if (url === "t3code-convene://") void takeTimPushClick();
      })
    : undefined;
  if (timPush) void takeTimPushClick();
  refresh();
  return () => {
    foreground.remove();
    network.remove();
    tokens?.remove();
    links?.remove();
  };
}
