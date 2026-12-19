import { NativeModules, Platform } from "react-native";

type Status = {
  readonly state: "stopped" | "connecting" | "connected" | "revoked" | "changed";
  readonly gap: boolean;
  readonly gapRefreshPending: boolean;
  readonly notificationsAllowed: boolean;
  readonly batteryUnrestricted: boolean;
};

interface AndroidBackgroundPush {
  supported(): Promise<boolean>;
  prefersVendor(): Promise<boolean>;
  start(
    base: string,
    refreshToken: string,
    installation: string,
    device: string,
    generation: string,
    url: string,
    credential: string,
    expiresAt: string,
    channelLabel: string,
    serviceLabel: string,
    resume: boolean,
  ): Promise<void>;
  stop(): Promise<void>;
  status(): Promise<Status>;
  markGapRefreshRequested(): void;
  openBatterySettings(): Promise<void>;
  takePendingClick(): Promise<string | null>;
}

export const backgroundPush =
  Platform.OS === "android"
    ? (NativeModules.ConveneBackgroundPush as AndroidBackgroundPush | undefined)
    : undefined;
