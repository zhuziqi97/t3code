import { requireOptionalNativeModule } from "expo";
import * as Application from "expo-application";
import { fetch } from "expo/fetch";
import { getItemAsync, setItemAsync } from "expo-secure-store";
import { useGT } from "gt-react-native";
import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AppState, Platform, View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { Sheet } from "../../components/ui/Sheet";
import { whenLaunchSettled } from "../../lib/launchSettled";
import { isConveneInternalBuild, isConveneMobileBuild } from "../../lib/mobileBranding";
import { defaultConvenePlatform } from "../connection/conveneAccount";
import { SettingsRow } from "../settings/components/SettingsRow";
import {
  checkConveneAndroidUpdate,
  CONVENE_ANDROID_APPLICATION_ID,
  type ConveneAndroidRelease,
} from "./convene-android-updates";

interface AndroidUpdatesModule {
  supportedAbis?: () => ReadonlyArray<string>;
  download(
    url: string,
    version: string,
    build: number,
    size: number,
    sha256: string,
  ): Promise<"verified" | "cancelled" | "invalid" | "unavailable" | "unsupported">;
  cancelDownload(): void;
  install(): Promise<"installer" | "permission">;
  addListener(
    event: "onDownloadProgress",
    listener: (event: { percent: number }) => void,
  ): { remove(): void };
}

const installedBuild = Number(Application.nativeBuildVersion);
const native =
  Platform.OS === "android" &&
  isConveneMobileBuild &&
  !isConveneInternalBuild &&
  Application.applicationId === CONVENE_ANDROID_APPLICATION_ID &&
  Number.isSafeInteger(installedBuild) &&
  installedBuild >= 13
    ? requireOptionalNativeModule<AndroidUpdatesModule>("C3AndroidUpdates")
    : null;

const checkInterval = 24 * 60 * 60 * 1000;
const lastCheckKey = "c3.android-updates.last-check";

const UpdateCheck = createContext<{ checking: boolean; check: () => void } | null>(null);

export function ConveneAndroidUpdateProvider({ children }: { readonly children: ReactNode }) {
  return native ? <OfficialUpdates nativeModule={native}>{children}</OfficialUpdates> : children;
}

export function ConveneAndroidUpdateRow() {
  const gt = useGT();
  const update = useContext(UpdateCheck);
  if (!update) return null;

  return (
    <SettingsRow
      icon="arrow.down.circle"
      label={gt`Check for Android updates`}
      value={update.checking ? gt`Checking…` : undefined}
      disabled={update.checking}
      onPress={update.check}
    />
  );
}

function OfficialUpdates({
  children,
  nativeModule,
}: {
  readonly children: ReactNode;
  readonly nativeModule: AndroidUpdatesModule;
}) {
  const gt = useGT();
  const [update, setUpdate] = useState<ConveneAndroidRelease | null>(null);
  const [checking, setChecking] = useState(false);
  const checkingNow = useRef(false);
  const lastCheck = useRef<number | null>(null);

  async function check(manual: boolean, isActive = () => true) {
    if (checkingNow.current || update) return;
    checkingNow.current = true;
    if (manual) setChecking(true);
    await (async () => {
      const last = lastCheck.current ?? Number(await getItemAsync(lastCheckKey).catch(() => null));
      const now = Date.now();
      if (!isActive() || (!manual && now - last < checkInterval)) return;
      lastCheck.current = now;
      void setItemAsync(lastCheckKey, String(now)).catch(() => undefined);
      const supportedAbis = nativeModule.supportedAbis?.();
      const result = await checkConveneAndroidUpdate(
        fetch,
        defaultConvenePlatform,
        installedBuild,
        supportedAbis,
      );
      if (!isActive()) return;
      if (result.kind === "available") {
        setUpdate(result);
      } else if (manual) {
        Dialog.alert(
          result.kind === "current"
            ? gt`Up to date`
            : result.kind === "unsupported"
              ? gt`This device is not supported. C3 Code Android updates require a 64-bit ARM (arm64-v8a) device.`
              : result.kind === "unavailable"
                ? gt`No official Android release is available.`
                : gt`The official Android release information is invalid.`,
        );
      }
    })().catch(() => {
      if (manual) {
        Dialog.alert(gt`Could not check for Android updates. Check your connection and try again.`);
      }
    });

    checkingNow.current = false;
    if (manual) setChecking(false);
  }

  const checkOnForeground = useEffectEvent((isActive: () => boolean) => check(false, isActive));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Checks the official channel only after launch and on foreground transitions.
  useEffect(() => {
    let mounted = true;
    let launched = false;
    const isActive = () => mounted && AppState.currentState === "active";
    const subscription = AppState.addEventListener("change", (state) => {
      if (launched && state === "active") void checkOnForeground(isActive);
    });
    void whenLaunchSettled().then(() => {
      launched = true;
      if (isActive()) void checkOnForeground(isActive);
    });
    return () => {
      mounted = false;
      subscription.remove();
    };
  }, []);

  return (
    <UpdateCheck value={{ checking, check: () => void check(true) }}>
      {children}
      {update && (
        <AndroidUpdateSheet
          nativeModule={nativeModule}
          update={update}
          onClose={() => setUpdate(null)}
        />
      )}
    </UpdateCheck>
  );
}

type DownloadState =
  | "idle"
  | "downloading"
  | "cancelling"
  | "verified"
  | "unavailable"
  | "unsupported"
  | "invalid"
  | "failed"
  | "installing"
  | "permission"
  | "install-failed";

function AndroidUpdateSheet({
  nativeModule,
  update,
  onClose,
}: {
  readonly nativeModule: AndroidUpdatesModule;
  readonly update: ConveneAndroidRelease;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [state, setState] = useState<DownloadState>("idle");
  const [progress, setProgress] = useState(0);
  const busy = useRef(false);
  const {
    version_name: version,
    build_number: build,
    release_notes: notes,
    size,
    sha256,
  } = update.release;

  async function download() {
    if (busy.current) return;
    busy.current = true;
    setProgress(0);
    setState("downloading");
    const subscription = nativeModule.addListener("onDownloadProgress", ({ percent }) => {
      setProgress(percent);
    });
    const result = await nativeModule
      .download(update.url, version, build, size, sha256)
      .catch(() => "failed" as const);
    setState(result === "cancelled" ? "idle" : result);
    subscription.remove();
    busy.current = false;
  }

  async function install() {
    if (busy.current) return;
    busy.current = true;
    setState("installing");
    const result = await nativeModule.install().catch(() => "install-failed" as const);
    setState(result === "installer" ? "verified" : result);
    busy.current = false;
  }

  const downloading = state === "downloading" || state === "cancelling";
  const ready = state === "verified" || state === "permission" || state === "install-failed";
  const sizeInMB = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(
    size / 1e6,
  );
  const status =
    state === "downloading"
      ? gt`Downloading… ${{ percent: String(progress) }}%`
      : state === "cancelling"
        ? gt`Cancelling…`
        : state === "permission"
          ? gt`Allow C3 Code to install apps in Android settings, then return here and tap Install update.`
          : state === "unavailable"
            ? gt`The Android download link is unavailable.`
            : state === "unsupported"
              ? gt`This device is not supported. C3 Code Android updates require a 64-bit ARM (arm64-v8a) device.`
              : state === "invalid"
                ? gt`The downloaded APK could not be verified.`
                : state === "failed"
                  ? gt`Download failed. Check your connection and try again.`
                  : state === "install-failed"
                    ? gt`Could not open the Android installer.`
                    : undefined;

  return (
    <Sheet
      title={gt`Android update`}
      onClose={onClose}
      dismissDisabled={downloading || state === "installing"}
    >
      <ScreenScrollView contentContainerClassName="gap-4 px-5 py-4">
        <AppText className="text-lg font-t3-semibold">
          {gt`Version ${{ version: `${version} (${build})` }}`}
        </AppText>
        <AppText className="text-foreground-muted">{gt`${{ size: sizeInMB }} MB`}</AppText>
        {notes.trim() ? <AppText>{notes}</AppText> : null}
        {status && <AppText accessibilityLiveRegion="polite">{status}</AppText>}
        <View className="flex-row flex-wrap gap-2">
          {downloading ? (
            <Button
              label={gt`Cancel download`}
              disabled={state === "cancelling"}
              onPress={() => {
                setState("cancelling");
                nativeModule.cancelDownload();
              }}
            />
          ) : (
            <>
              {state === "unsupported" ? null : (
                <Button
                  tone="primary"
                  label={
                    ready || state === "installing"
                      ? gt`Install update`
                      : state === "idle"
                        ? gt`Download APK`
                        : gt`Retry download`
                  }
                  loading={state === "installing"}
                  onPress={() => void (ready ? install() : download())}
                />
              )}
              <Button
                label={gt`Remind me later`}
                disabled={state === "installing"}
                onPress={onClose}
              />
            </>
          )}
        </View>
      </ScreenScrollView>
    </Sheet>
  );
}
