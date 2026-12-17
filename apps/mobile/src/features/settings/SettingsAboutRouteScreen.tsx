import { T, useGT } from "gt-react-native";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import * as Application from "expo-application";
import Constants from "expo-constants";
import { fetch } from "expo/fetch";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { useRef, useState } from "react";
import { Linking, Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useDeadlinePassed } from "../../lib/clock";
import { isConveneMobileBuild, mobileProductName } from "../../lib/mobileBranding";
import { defaultConvenePlatform, useConveneAccount } from "../connection/conveneAccount";
import {
  checkConveneAndroidUpdate,
  CONVENE_ANDROID_APPLICATION_ID,
  conveneAndroidDownloadAvailable,
} from "../updates/convene-android-updates";
import {
  type AppUpdateCheckState,
  isAppUpdateCheckAvailable,
  registerHiddenUpdateTap,
  runAppUpdateCheck,
} from "../updates/app-updates";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsScreen } from "./components/SettingsScreen";

export function SettingsAboutRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();

  return (
    <SettingsScreen title={gt`About`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <AppSettingsSection />
      </ScrollView>
    </SettingsScreen>
  );
}

function AppSettingsSection() {
  const gt = useGT();
  const [checkState, setCheckState] = useState<{
    readonly state: AppUpdateCheckState;
    // "Up to date" is a confirmation that fades back to idle.
    readonly settledUntil: number | null;
  }>({ state: "idle", settledUntil: null });
  const confirmationExpired = useDeadlinePassed(checkState.settledUntil);
  const updateState =
    checkState.state === "current" && confirmationExpired ? "idle" : checkState.state;
  const updateInFlight = useRef(false);
  const hiddenUpdateTapCount = useRef(0);

  const upstreamVersion = Constants.expoConfig?.extra?.upstreamVersion;
  const version =
    (isConveneMobileBuild ? Application.nativeApplicationVersion : null) ??
    Constants.expoConfig?.version ??
    "0.0.0";
  // Match app.config.ts's production fallback to avoid mislabeling builds as development.
  const variant = (Constants.expoConfig?.extra?.appVariant as string | undefined) ?? "production";
  const variantLabel = isConveneMobileBuild || variant === "production" ? "" : capitalize(variant);
  // EAS assigns build numbers remotely; only the installed binary knows its own.
  const build = Application.nativeBuildVersion;
  const versionWithBuild = build ? `${version} (${build})` : version;
  const versionLabel = variantLabel ? `${versionWithBuild} · ${variantLabel}` : versionWithBuild;
  const updateCheckAvailable = isAppUpdateCheckAvailable();
  const busy =
    updateState === "checking" || updateState === "downloading" || updateState === "restarting";

  async function checkForUpdate() {
    // disabled updates next render; the ref blocks same-frame double taps.
    if (updateInFlight.current) return;
    updateInFlight.current = true;
    // Failures arrive through onFailure; the settled result only matters for unlocking.
    await settlePromise(() =>
      runAppUpdateCheck({
        applyMode: "immediate",
        onFailure: (message) => Dialog.alert(gt`Update failed`, message),
        onStateChange: (state) =>
          setCheckState({
            state,
            settledUntil: state === "current" ? Date.now() + 3000 : null,
          }),
      }),
    );
    updateInFlight.current = false;
  }

  function handleVersionPress() {
    if (!updateCheckAvailable || updateInFlight.current) return;
    const tap = registerHiddenUpdateTap(hiddenUpdateTapCount.current);
    hiddenUpdateTapCount.current = tap.nextCount;
    if (tap.shouldCheck) {
      void checkForUpdate();
    }
  }

  const statusLabel =
    updateState === "checking"
      ? gt`Checking…`
      : updateState === "downloading"
        ? gt`Downloading…`
        : updateState === "ready"
          ? gt`Update ready`
          : updateState === "restarting"
            ? gt`Restarting…`
            : updateState === "current"
              ? gt`Up to date`
              : null;

  const versionRow = (
    <View className="flex-row items-center gap-4 p-4">
      <SymbolView
        name="info.circle"
        size={22}
        tintColorClassName="accent-icon"
        type="monochrome"
        weight="regular"
      />
      <Text className="flex-1 text-lg text-foreground">
        <T>Version</T>
      </Text>
      <View className="items-end">
        <Text className="text-lg text-foreground-muted">{versionLabel}</Text>
        {statusLabel ? (
          <Text className="text-xs text-foreground-muted/70">{statusLabel}</Text>
        ) : null}
      </View>
    </View>
  );

  return (
    <SettingsSection
      title={
        isConveneMobileBuild
          ? mobileProductName
          : gt({ context: "settings section about this mobile app" })`App`
      }
      footer={
        isConveneMobileBuild
          ? gt`Convene independently maintains this unofficial derivative of the T3 Code source. T3 Tools, Inc. has no affiliation with or endorsement of this project.`
          : undefined
      }
    >
      <SettingsRow icon="internaldrive" label={gt`Client Storage`} target="SettingsClientStorage" />
      <SettingsRow icon="stethoscope" label={gt`Diagnostics`} target="SettingsDiagnostics" />
      <SettingsRow
        icon="doc.on.doc"
        label={gt`Open source licenses`}
        target="SettingsOpenSourceLicenses"
      />
      {!isConveneMobileBuild && (
        <SettingsRow icon="doc.text" label={gt`Legal`} fullScreenTarget="SettingsLegal" />
      )}
      {updateCheckAvailable ? (
        <Pressable
          accessibilityLabel={gt`Version ${{ version: versionLabel }}`}
          accessibilityRole="text"
          disabled={busy}
          onPress={handleVersionPress}
        >
          {versionRow}
        </Pressable>
      ) : (
        versionRow
      )}
      {isConveneMobileBuild && upstreamVersion ? (
        <View className="flex-row items-center gap-4 p-4">
          <SymbolView
            name="doc.text"
            size={22}
            tintColorClassName="accent-icon"
            type="monochrome"
            weight="regular"
          />
          <Text className="flex-1 text-lg text-foreground">
            <T>Upstream version</T>
          </Text>
          <Text className="text-lg text-foreground-muted">{upstreamVersion}</Text>
        </View>
      ) : null}
      {isConveneMobileBuild &&
      Platform.OS === "android" &&
      Application.applicationId === CONVENE_ANDROID_APPLICATION_ID ? (
        <ConveneAndroidUpdateRow build={Number(build)} />
      ) : null}
    </SettingsSection>
  );
}

function ConveneAndroidUpdateRow({ build }: { readonly build: number }) {
  const account = useConveneAccount();
  const base = account.account?.base ?? account.preferredBase ?? defaultConvenePlatform;
  return <ConveneAndroidUpdate key={base} base={base} build={build} />;
}

function ConveneAndroidUpdate({ base, build }: { readonly base: string; readonly build: number }) {
  const gt = useGT();
  const inFlight = useRef(false);
  const [checking, setChecking] = useState(false);
  const check = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setChecking(true);
    try {
      const result = await checkConveneAndroidUpdate(fetch, base, build);
      switch (result.kind) {
        case "unavailable":
          Dialog.alert(gt`No Android preview is available from this platform.`);
          break;
        case "current":
          Dialog.alert(gt`Up to date`);
          break;
        case "bad-link":
          Dialog.alert(gt`The Android download link is unavailable.`);
          break;
        case "available": {
          const {
            version_name: version,
            build_number: build,
            release_notes: notes,
          } = result.release;
          Dialog.confirm({
            title: gt`Android preview ${{ version }} (${{ build: String(build) }})`,
            message: notes.trim() || undefined,
            confirmText: gt`Open APK download`,
            onConfirm: () => {
              void (async () => {
                try {
                  if (await conveneAndroidDownloadAvailable(fetch, result.url)) {
                    await Linking.openURL(result.url);
                    return;
                  }
                } catch {
                  // The preview may have been withdrawn since the check.
                }
                Dialog.alert(gt`The Android download link is unavailable.`);
              })();
            },
          });
          break;
        }
      }
    } catch {
      Dialog.alert(gt`Could not check for Android updates. Check your connection and try again.`);
    } finally {
      inFlight.current = false;
      setChecking(false);
    }
  };
  const buildKnown = Number.isSafeInteger(build) && build > 0;
  return (
    <SettingsRow
      icon="arrow.down.circle"
      label={gt`Check for Android updates`}
      value={
        checking ? gt`Checking…` : !buildKnown ? gt`Installed build number unavailable` : undefined
      }
      disabled={checking || !buildKnown}
      onPress={() => void check()}
    />
  );
}

function capitalize(value: string): string {
  return value.length > 0 ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}
