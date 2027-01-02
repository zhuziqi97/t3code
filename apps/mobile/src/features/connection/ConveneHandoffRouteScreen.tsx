import { openConvenePrivacy } from "./convenePrivacy";
import { useIsFocused, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Linking, Pressable, View } from "react-native";

import * as Notifications from "expo-notifications";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import type { ConvenePushPreferenceChange } from "./convenePushBinding";
import {
  pushPreferences,
  convenePushAvailable,
  readBackgroundPushSelection,
  syncConvenePush,
  timPush,
} from "./convenePush";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { SymbolView } from "../../components/ui/AppSymbol";
import { confirm } from "../../components/ui/Dialog";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { ListSection } from "../../components/ui/ListSection";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { isConveneMobileBuild } from "../../lib/mobileBranding";
import { ConveneSettingsRow } from "../settings/components/ConveneSettingsRow";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { openSettings } from "../settings/settings-navigation";
import {
  defaultConvenePlatform,
  refreshConvene,
  signInConvene,
  signOutConvene,
  useConveneAccount,
} from "./conveneAccount";
import { conveneComputerStatus } from "./conveneComputers";
import { isConveneHttpError } from "./conveneAccess";
import { ConvenePushDiagnostics } from "./ConvenePushDiagnostics";
import { convenePlatformUrl, type ConvenePushPreferences } from "./conveneAccountApi";
import {
  platformAccountKey,
  type SavedConveneAccount,
  type ConveneContinuation,
} from "./conveneAccountStorage";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";

type OpenComputerParams = {
  readonly accountKey?: string;
  readonly platform?: string;
  readonly runnerId?: string;
  readonly threadId?: string;
  readonly handoff?: string;
};

export function ConveneHandoffRouteScreen({
  route,
}: StaticScreenProps<OpenComputerParams | undefined>) {
  return isConveneMobileBuild ? (
    <ConveneHandoffScreen key={JSON.stringify(route.params ?? {})} target={route.params} />
  ) : null;
}

function ConveneHandoffScreen({ target }: { readonly target?: OpenComputerParams | undefined }) {
  const gt = useGT();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const focused = useIsFocused();
  const state = useConveneAccount();
  const targetPlatform = convenePlatformUrl(target?.platform, __DEV__);
  const runnerId = target?.runnerId;
  const mismatch =
    target?.accountKey !== undefined &&
    (!state.account || platformAccountKey(state.account) !== target.accountKey);
  const activeForTarget =
    !mismatch &&
    targetPlatform !== null &&
    runnerId !== undefined &&
    state.account?.base === targetPlatform;
  const status = activeForTarget ? conveneComputerStatus(state, runnerId) : null;
  const targetRelay =
    activeForTarget && (status === "online" || status === "alternate")
      ? state.relays.get(runnerId)
      : undefined;
  const resumed = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the requested browser session once its relay has registered
  useEffect(() => {
    if (!focused || resumed.current || !targetRelay || !target?.threadId) return;
    resumed.current = true;
    selectDetail({
      name: "Thread",
      params: {
        environmentId: targetRelay.environmentId,
        threadId: target.threadId,
        revealInThreadList: true,
      },
    });
  }, [focused, selectDetail, target?.threadId, targetRelay]);

  const operation = useConveneOperation();
  const openEnvironments = () => openSettings(navigation, "SettingsEnvironments");
  const needsSignIn = !state.account || (targetPlatform !== null && !activeForTarget);

  return (
    <SettingsScreen
      title={gt`Convene account`}
      refresh={
        activeForTarget
          ? {
              onPress: () => void operation.run(refreshConvene),
              disabled: state.refreshing || operation.working,
              accessibilityLabel: gt`Refresh computers`,
            }
          : undefined
      }
    >
      <ScrollView contentContainerClassName="gap-4 px-5 py-4">
        {target?.handoff ? (
          <Text>{gt`This older Convene link has expired. Sign in to choose a computer from your account.`}</Text>
        ) : null}
        {mismatch ? (
          <>
            {state.issue !== "revoked" && (
              <Text>{gt`This item was opened under a different Convene authorization.`}</Text>
            )}
            {!state.account && (
              <Button
                label={gt`Convene account`}
                onPress={() => navigation.navigate("SettingsConveneAccount")}
                fullWidth
              />
            )}
          </>
        ) : needsSignIn ? (
          <ConveneSignIn
            address={targetPlatform ?? state.preferredBase ?? defaultConvenePlatform}
            target={runnerId ? { runnerId, threadId: target?.threadId } : undefined}
            fixedAddress={targetPlatform !== null}
            operation={operation}
          />
        ) : (
          <>
            {runnerId &&
            target?.threadId &&
            (state.relays.has(runnerId) ||
              (state.issue !== "network" && state.issue !== "unavailable")) ? (
              <Text accessibilityLiveRegion="polite">
                {status === "disabled"
                  ? gt`Enable this computer’s Convene connection in My computers, then reopen the session link.`
                  : status === "not-connected"
                    ? gt`Not connected`
                    : status === "denied" || status === "network"
                      ? gt`In My computers, select this computer and tap Reconnect.`
                      : typeof status === "number"
                        ? gt`Connection unavailable (HTTP ${{ status }})`
                        : status === "unavailable"
                          ? gt`Connection unavailable`
                          : state.runnersLoaded && status === "missing"
                            ? gt`This computer is unavailable in the signed-in Convene account.`
                            : status === "reconnecting"
                              ? gt`Reconnecting…`
                              : gt`Connecting…`}
              </Text>
            ) : null}
            <Button label={gt`Your computers`} onPress={openEnvironments} fullWidth />
          </>
        )}
        <ConveneAccountNotice issue={operation.failed ? "authorization" : state.issue} />
      </ScrollView>
    </SettingsScreen>
  );
}

export function SettingsConveneAccountRouteScreen(_props: StaticScreenProps<undefined>) {
  return isConveneMobileBuild ? <ConveneAccountSettings /> : null;
}

function ConveneAccountSettings() {
  const state = useConveneAccount();
  const account = state.account;
  return (
    <ConveneAccountContent
      key={account ? platformAccountKey(account) : "signed-out"}
      state={state}
    />
  );
}

async function notificationPermission() {
  const permission = await Notifications.getPermissionsAsync();
  if (!permission.granted)
    return permission.status === Notifications.PermissionStatus.UNDETERMINED
      ? "pending"
      : "blocked";
  const channel = timPush ? await Notifications.getNotificationChannelAsync("convene") : null;
  return channel?.importance === Notifications.AndroidImportance.NONE ? "blocked" : "allowed";
}

function NotificationKinds({ account }: { account: SavedConveneAccount }) {
  const gt = useGT();
  const [result, setResult] = useState<{
    identity: SavedConveneAccount["identity"];
    preferences?: ConvenePushPreferences;
    failure?: "unsupported" | "failed";
  }>();
  const [saving, setSaving] = useState(false);
  const [detailExpanded, setDetailExpanded] = useState(false);
  const pending = useRef(false);
  const { identity } = account;
  const { preferences, failure } = result?.identity === identity ? result : {};

  const sync = useCallback(
    (change?: ConvenePushPreferenceChange) =>
      pushPreferences(account, change).then(
        (value) => setResult({ identity, preferences: value }),
        (error: unknown) => {
          // A timed-out POST may have committed. Reload before the next full replacement.
          setResult({
            identity,
            failure:
              isConveneHttpError(error) && [404, 405].includes(error.status)
                ? "unsupported"
                : "failed",
          });
        },
      ),
    [account, identity],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read this device's settings on entry or authorization change.
  useEffect(() => {
    void sync();
  }, [sync]);

  async function update(change: ConvenePushPreferenceChange) {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    await sync(change);
    pending.current = false;
    setSaving(false);
  }

  if (failure === "unsupported")
    return (
      <ConveneSettingsRow
        label={gt`This platform does not support notification categories.`}
        divider
      />
    );
  if (failure)
    return (
      <ConveneSettingsRow
        label={gt`Could not sync notifications. Try again.`}
        onPress={() => {
          setResult(undefined);
          void sync();
        }}
        directAction
        divider
      />
    );
  if (!preferences)
    return <ConveneSettingsRow label={gt`Loading notification settings…`} divider />;
  const { disabled_kinds: disabled, lock_screen_detail: detail } = preferences;
  const details = [
    ["hidden", gt`Hide details`],
    ["title", gt`Show title`],
    ["title_and_project", gt`Show title and source`],
  ] as const;
  const kinds = [
    ["approval_required", gt`Approval requests`],
    ["user_input_required", gt`Requests for input`],
    ["issue_mentioned", gt`Issue mentions`],
    ["issue_commented", gt`New issue comments`],
    ["issue_status_changed", gt`Issue status changes`],
    ["issue_assigned", gt`Issues assigned to me`],
    ["task_completed", gt`End of turn`],
  ] as const;
  return (
    <>
      {kinds.map(([kind, label]) => {
        const checked = !disabled.includes(kind);
        const needsAccess = kind.startsWith("issue_") && !account.platformData;
        return (
          <ConveneSettingsRow
            key={kind}
            label={label}
            {...(needsAccess && { description: gt`Authorize messages and issues` })}
            checked={checked}
            disabled={saving || needsAccess}
            onPress={() => void update({ kind, disabled })}
            divider
            accessory={
              <View
                pointerEvents="none"
                importantForAccessibility="no-hide-descendants"
                accessibilityElementsHidden
              >
                <ThemedSwitch
                  accessibilityLabel={label}
                  value={checked}
                  disabled={saving || needsAccess}
                />
              </View>
            }
          />
        );
      })}
      <ConveneSettingsRow
        label={gt`Lock screen details`}
        description={
          detail === undefined
            ? gt`This platform does not support lock screen preferences.`
            : details.find(([value]) => value === detail)?.[1]
        }
        expanded={detail === undefined ? undefined : detailExpanded}
        onPress={detail === undefined ? undefined : () => setDetailExpanded(!detailExpanded)}
        divider
      />
      {detail !== undefined &&
        detailExpanded &&
        details.map(([value, label]) => (
          <ListChoiceRow
            key={value}
            label={label}
            description={
              value === "title_and_project"
                ? gt`May also show the project and computer name. Automatically generated titles stay hidden.`
                : value === "title"
                  ? gt`Automatically generated titles stay hidden.`
                  : undefined
            }
            selected={value === detail}
            disabled={saving}
            separated
            onPress={() => {
              if (value !== detail) void update({ lockScreenDetail: value, disabled });
            }}
          />
        ))}
    </>
  );
}

function ConveneNotificationSettings({ account }: { account: SavedConveneAccount }) {
  const gt = useGT();
  const operation = useConveneOperation();
  const [permission, setPermission] =
    useState<Awaited<ReturnType<typeof notificationPermission>>>();
  const [background, setBackground] =
    useState<Awaited<ReturnType<typeof readBackgroundPushSelection>>>();
  const focused = useIsFocused();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read device permission and channel when returning from system settings.
  useEffect(() => {
    if (!focused) return;
    let active = true;
    const refresh = () => {
      void notificationPermission().then(
        (value) => {
          if (active) setPermission(value);
        },
        () => {
          if (active) setPermission(undefined);
        },
      );
      void readBackgroundPushSelection(account).then(
        (selection) => {
          if (active) setBackground(selection);
        },
        () => {},
      );
    };
    refresh();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") refresh();
    });
    return () => {
      active = false;
      subscription.remove();
    };
  }, [account, focused]);

  function updatePush(enabled: boolean, choice?: "centrifugo") {
    return operation.run(async () => {
      const registration = await syncConvenePush(
        account,
        gt`Convene notifications`,
        enabled ? "register" : "unregister",
        undefined,
        choice,
      ).finally(async () => {
        setBackground(await readBackgroundPushSelection(account));
        setPermission(await notificationPermission());
      });
      if (choice && registration === null) throw new Error("Built-in push did not start.");
    });
  }

  const label = gt`Receive notifications`;
  const syncError = operation.failed ? gt`Could not sync notifications. Try again.` : undefined;
  const builtInDescription = gt`Built-in push keeps a connection open and shows a persistent notification.`;
  return (
    <ListSection>
      {convenePushAvailable && background?.needsSetup && (
        <ConveneSettingsRow
          label={gt`Enable built-in push`}
          description={[builtInDescription, syncError].filter(Boolean).join("\n")}
          disabled={operation.working}
          onPress={() => void updatePush(true, "centrifugo")}
          directAction
          divider
        />
      )}
      {convenePushAvailable && background !== undefined && !background?.needsSetup && (
        <ConveneSettingsRow
          label={label}
          divider
          description={syncError ?? gt`Manage notifications on this phone`}
          accessory={
            <ThemedSwitch
              accessibilityLabel={label}
              disabled={operation.working}
              value={!account.pushDisabled}
              onValueChange={(enabled) => void updatePush(enabled)}
            />
          }
        />
      )}
      {convenePushAvailable && focused && !account.pushDisabled && (
        <NotificationKinds account={account} />
      )}
      <ConveneSettingsRow
        label={gt`System notification settings`}
        detail={
          permission === "allowed"
            ? gt`Allowed`
            : permission === "blocked"
              ? gt`Not allowed`
              : permission === "pending"
                ? gt`Not requested`
                : gt`Unknown`
        }
        onPress={() => void operation.run(() => Linking.openSettings())}
        divider
      />
      <ConvenePushDiagnostics
        account={account}
        permission={permission}
        onSelectionChange={setBackground}
      />
    </ListSection>
  );
}

function ConveneAccountContent({ state }: { state: ReturnType<typeof useConveneAccount> }) {
  const gt = useGT();
  const operation = useConveneOperation();
  const [advanced, setAdvanced] = useState(false);
  const [editingAddress, setEditingAddress] = useState(false);
  const account = state.account;
  const username = account?.identity.username;
  const displayName = account?.identity.display_name?.trim() || username;

  return (
    <SettingsScreen title={gt`Convene account`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-3 px-[16px] pt-2 pb-6"
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        {account ? (
          <>
            <ListSection>
              <ConveneSettingsRow
                icon="person.crop.circle"
                label={displayName ?? account.identity.username}
                description={displayName !== username ? `@${username}` : undefined}
                divider
              />
              <ConveneSettingsRow
                label={gt`Phone authorization`}
                description={
                  account.platformData ? gt`Computers, messages and issues` : gt`Computers only`
                }
                divider
              />
              {!account.platformData && (
                <ConveneSettingsRow
                  label={gt`Authorize messages and issues`}
                  directAction
                  onPress={() =>
                    void operation.run(() =>
                      signInConvene(account.base, {
                        platformData: true,
                        upgradeDeviceId: account.identity.device_id,
                      }),
                    )
                  }
                  disabled={operation.working}
                  divider
                />
              )}
              <ConveneSettingsRow
                label={gt`Manage phone authorizations`}
                directAction
                onPress={() =>
                  void operation.run(() => Linking.openURL(account.base + "/mobile/devices"))
                }
                disabled={operation.working}
              />
            </ListSection>
            <ConveneNotificationSettings key={platformAccountKey(account)} account={account} />
            <ListSection>
              <ConveneSettingsRow
                label={gt`Switch Convene account`}
                directAction
                onPress={() => void operation.run(() => signInConvene(account.base))}
                disabled={operation.working}
                divider
              />
              <ConveneSettingsRow
                label={gt`Advanced`}
                expanded={advanced}
                divider={advanced}
                onPress={() => setAdvanced(!advanced)}
              />
              {advanced && (
                <View className="bg-subtle">
                  <View className="gap-1 border-b border-border-subtle px-[16px] py-3">
                    <Text className="text-[13px] text-foreground-muted">{gt`Convene address`}</Text>
                    <Text selectable className="text-[15px]">
                      {account.base}
                    </Text>
                  </View>
                  <View className="flex-row items-center gap-2 border-b border-border-subtle px-[16px] py-2">
                    <View className="min-w-0 flex-1 gap-1">
                      <Text className="text-[13px] text-foreground-muted">{gt`Phone device ID`}</Text>
                      <Text selectable className="text-[15px]">
                        {account.identity.device_id}
                      </Text>
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={gt`Copy phone device ID`}
                      className="size-[44px] items-center justify-center rounded-full active:bg-subtle-strong android:size-[48px]"
                      onPress={() => copyTextWithHaptic(account.identity.device_id)}
                    >
                      <SymbolView
                        name="doc.on.doc"
                        size={18}
                        tintColorClassName="accent-icon-muted"
                      />
                    </Pressable>
                  </View>
                  <ConveneSettingsRow
                    label={gt`Change Convene address`}
                    expanded={editingAddress}
                    onPress={() => setEditingAddress(!editingAddress)}
                    disabled={operation.working}
                  />
                  {editingAddress && (
                    <View className="px-[16px] pb-3">
                      <ConveneSignIn address={account.base} editingAddress operation={operation} />
                    </View>
                  )}
                </View>
              )}
            </ListSection>
            <ListSection>
              <ConveneSettingsRow
                label={gt`Sign out`}
                onPress={() =>
                  confirm({
                    title: gt`Sign out?`,
                    message: gt`This phone will disconnect from Convene. Your computers stay paired with Convene. Separate device and agent authorizations remain in effect.`,
                    cancelText: gt`Cancel`,
                    confirmText: gt`Sign out`,
                    destructive: true,
                    onConfirm: () => void operation.run(signOutConvene),
                  })
                }
                disabled={operation.working}
                danger
              />
            </ListSection>
          </>
        ) : (
          <>
            <ConveneSettingsRow
              icon="person.crop.circle"
              label={state.ready ? gt`Signed out` : gt`Checking`}
            />
            <ConveneSignIn
              address={state.preferredBase ?? defaultConvenePlatform}
              operation={operation}
            />
          </>
        )}
        <ConveneAccountNotice issue={operation.failed ? "operation" : state.issue} />
      </ScrollView>
    </SettingsScreen>
  );
}

export function ConveneStartActions() {
  const gt = useGT();
  const navigation = useNavigation();
  const { account, preferredBase, issue } = useConveneAccount();
  const operation = useConveneOperation();

  return (
    <View className="w-full gap-3">
      {account ? (
        <Button
          label={gt`Your computers`}
          tone="primary"
          onPress={() => openSettings(navigation, "SettingsEnvironments")}
          fullWidth
        />
      ) : (
        <ConveneSignIn
          address={preferredBase ?? defaultConvenePlatform}
          returnToHome
          operation={operation}
        />
      )}
      <Button
        label={gt`Connect on a local network`}
        fullWidth
        onPress={() => navigation.navigate("ConnectionsNew")}
      />
      <ConveneAccountNotice issue={operation.failed ? "authorization" : issue} />
    </View>
  );
}

function ConveneSignIn({
  address,
  target,
  returnToHome,
  editingAddress,
  fixedAddress,
  operation,
}: {
  readonly address: string;
  readonly target?: ConveneContinuation | undefined;
  readonly returnToHome?: boolean;
  readonly editingAddress?: boolean;
  readonly fixedAddress?: boolean;
  readonly operation: ReturnType<typeof useConveneOperation>;
}) {
  const gt = useGT();
  const { ready } = useConveneAccount();
  const [editing, setEditing] = useState(editingAddress ?? false);
  const [platformOverride, setPlatformOverride] = useState<string | null>(null);
  const platform = platformOverride ?? address;

  return (
    <View className="w-full gap-2">
      {editing ? (
        <AppTextInput
          className="min-h-12 rounded-2xl bg-grouped-card px-3 text-foreground"
          accessibilityLabel={gt`Convene address`}
          placeholder={address}
          keyboardType="url"
          autoCapitalize="none"
          autoCorrect={false}
          value={platform}
          onChangeText={setPlatformOverride}
        />
      ) : fixedAddress ? (
        <Text className="text-foreground-muted">{platform}</Text>
      ) : null}
      <Button
        label={gt`Sign in with Convene`}
        tone="primary"
        fullWidth
        loading={operation.working}
        disabled={!ready || !convenePlatformUrl(platform, __DEV__)}
        onPress={() =>
          void operation.run(async () => {
            const options = target ? { target } : returnToHome ? { returnToHome } : undefined;
            await signInConvene(platform, options);
          })
        }
      />
      <Button
        label={gt`Privacy Policy`}
        fullWidth
        tone="text"
        onPress={() => void openConvenePrivacy(platform)}
      />
      {!fixedAddress && !editingAddress && !editing ? (
        <Button
          label={gt`Change Convene address`}
          fullWidth
          tone="text"
          onPress={() => setEditing(true)}
        />
      ) : null}
    </View>
  );
}

function useConveneOperation() {
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState(false);
  async function run(action: () => Promise<unknown>) {
    setWorking(true);
    setFailed(false);
    try {
      await action();
    } catch {
      setFailed(true);
    }
    setWorking(false);
  }
  return { working, failed, run };
}

export function ConveneAccountNotice({
  issue,
}: {
  readonly issue: ReturnType<typeof useConveneAccount>["issue"] | "operation";
}) {
  const gt = useGT();
  if (issue === null) return null;
  const messages = {
    network: gt`Could not reach Convene. Check your network connection and try again.`,
    unavailable: gt`Could not update the Convene connection. Try again.`,
    authorization: gt`Convene sign-in failed. Try again or check the platform address.`,
    revoked: gt`This phone's Convene authorization ended. Sign in to connect again.`,
    "logout-pending": gt`Signed out on this phone. Convene will revoke this phone when it can reconnect.`,
    operation: gt`Could not complete this Convene action. Try again.`,
  };
  return <Text accessibilityLiveRegion="polite">{messages[issue]}</Text>;
}
