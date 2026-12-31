import { useIsFocused, useNavigation } from "@react-navigation/native";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react-native";
import { use, useEffect, useRef, useState, type ReactNode } from "react";
import { AppState, Platform, View } from "react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { useContentTopInset } from "../../components/ui/useBarInset";
import { useStableCallback } from "../../lib/useStableCallback";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { openSettings } from "../settings/settings-navigation";
import {
  defaultConvenePlatform,
  signInConvene,
  withConvenePlatformAccess,
  useConveneAccount,
} from "../connection/conveneAccount";
import { ConveneHttpError } from "../connection/conveneAccountApi";
import { platformAccountKey, type SavedConveneAccount } from "../connection/conveneAccountStorage";
import { useWorkspaceTabControls } from "../layout/workspace/WorkspaceTabsContext";

import { createConvenePlatformApi } from "./platformApi";

export function convenePlatformApi(account: SavedConveneAccount) {
  return createConvenePlatformApi(account, withConvenePlatformAccess);
}

const isConveneHttpError = Schema.is(ConveneHttpError);

type LoadState<T> = {
  readonly key: string;
  readonly data?: T;
  readonly error?: unknown;
  readonly loading: boolean;
};

export { platformAccountKey };

export function usePlatformData<T>(
  key: string,
  load: () => Promise<T>,
  refreshSignal?: string | null,
) {
  const focused = useIsFocused();
  const pane = use(NativeWorkspaceTabActivityContext);
  const active = focused && (pane?.active ?? true);
  const [state, setState] = useState<LoadState<T>>({ key, loading: true });
  const revision = useRef(0);
  const currentLoad = useStableCallback(load);
  const refresh = useStableCallback(async (requestKey: string = key) => {
    const request = ++revision.current;
    setState((current) => ({
      key: requestKey,
      ...(current.key === requestKey && current.data !== undefined ? { data: current.data } : {}),
      loading: true,
    }));
    try {
      const data = await currentLoad();
      if (request === revision.current) setState({ key: requestKey, data, loading: false });
    } catch (error) {
      if (request !== revision.current) return;
      const status = isConveneHttpError(error) ? error.status : null;
      const failure = { key: requestKey, error, loading: false };
      const noAccess = status === 401 || status === 403 || status === 404;
      setState((current) =>
        noAccess || current.key !== requestKey || current.data === undefined
          ? failure
          : { ...failure, data: current.data },
      );
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- queries the platform when this section or its filter becomes visible
  useEffect(() => {
    if (!active) return;
    if (AppState.currentState !== "background") void refresh(key);
    const subscription =
      refreshSignal === undefined
        ? AppState.addEventListener("change", (next) => {
            if (next === "active") void refresh(key);
          })
        : undefined;
    return () => {
      revision.current += 1;
      subscription?.remove();
    };
  }, [active, key, refresh, refreshSignal]);
  return { ...(state.key === key ? state : { key, loading: true }), refresh };
}

export function PlatformError(props: {
  readonly error: unknown;
  readonly retry: () => void;
  readonly authorize?: () => void;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const status = isConveneHttpError(props.error) ? props.error.status : null;
  const consent =
    isConveneHttpError(props.error) && props.error.code === "MOBILE_PLATFORM_CONSENT_REQUIRED";
  return (
    <View className="gap-2 rounded-xl border border-border p-4">
      <Text accessibilityRole="alert" className="text-foreground">
        {consent
          ? gt`Convene needs your approval to access messages and issues.`
          : status === 401
            ? gt`Your Convene authorization has expired. Sign in again to continue.`
            : status === 403 || status === 404
              ? gt`This resource is unavailable or you no longer have access.`
              : gt`Unable to reach Convene. Pull down or retry to refresh.`}
      </Text>
      {consent && props.authorize ? (
        <Button label={gt`Authorize access`} onPress={props.authorize} />
      ) : status === 401 ? (
        <Button
          label={gt`Convene account`}
          onPress={() => openSettings(navigation, "SettingsConveneAccount")}
        />
      ) : (
        <Button tone="text" label={gt`Retry`} onPress={props.retry} />
      )}
    </View>
  );
}

export function PlatformFrame(props: {
  readonly children: ReactNode;
  readonly loading?: boolean;
  readonly refresh?: () => void;
  readonly workspace?: boolean;
  readonly filters?: ReactNode;
  readonly compact?: boolean;
}) {
  const top = useContentTopInset();
  const insets = use(SafeAreaInsetsContext);
  const workspace = useWorkspaceTabControls();
  const bottom = Math.max(
    insets?.bottom ?? 0,
    props.workspace ? (workspace?.bottomClearance ?? 0) : 0,
  );
  return (
    <View className="flex-1 bg-screen" style={props.filters ? { paddingTop: top } : undefined}>
      {props.filters && (
        <View className="mx-auto w-full max-w-[760px] border-b border-border-subtle px-[16px]">
          {props.filters}
        </View>
      )}
      <NativeScrollView
        className="flex-1 bg-screen"
        contentInsetAdjustmentBehavior={
          Platform.OS === "ios" && !props.filters ? "automatic" : "never"
        }
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingTop: props.filters ? 0 : props.compact ? 8 : 16,
          paddingBottom: 20 + bottom,
        }}
        refreshControl={
          props.refresh ? (
            <RefreshControl refreshing={props.loading === true} onRefresh={props.refresh} />
          ) : undefined
        }
      >
        <View
          className={
            props.compact
              ? "mx-auto w-full max-w-[760px] gap-2 px-[16px]"
              : "mx-auto w-full max-w-[760px] gap-4 px-4"
          }
        >
          {props.children}
        </View>
      </NativeScrollView>
    </View>
  );
}

export function PlatformPager(props: {
  readonly page: number;
  readonly pages: number;
  readonly onPage: (page: number) => void;
}) {
  const gt = useGT();
  if (props.pages <= 1) return null;
  return (
    <View className="flex-row flex-wrap items-center justify-between gap-2">
      <Button
        label={gt`Previous`}
        disabled={props.page <= 1}
        onPress={() => props.onPage(props.page - 1)}
      />
      <Text className="text-foreground-muted">{gt`Page ${{ page: props.page }} of ${{ total: props.pages }}`}</Text>
      <Button
        label={gt`Next`}
        disabled={props.page >= props.pages}
        onPress={() => props.onPage(props.page + 1)}
      />
    </View>
  );
}

export function PlatformGate(props: {
  readonly workspace?: boolean;
  readonly requiredAccountKey?: string;
  readonly fallbackHeader?: ReactNode;
  readonly children: (account: SavedConveneAccount, authorize: () => void) => ReactNode;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { ready, account, preferredBase, issue } = useConveneAccount();
  const [authorizing, setAuthorizing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const authorize = () => {
    setError(null);
    setAuthorizing(true);
    const base = account?.base ?? preferredBase ?? defaultConvenePlatform;
    void signInConvene(base, {
      platformData: true,
      ...(account ? { upgradeDeviceId: account.identity.device_id } : {}),
    })
      .catch((cause) => {
        setError(
          isConveneHttpError(cause) && cause.message
            ? cause.message
            : gt`Could not complete Convene authorization.`,
        );
      })
      .finally(() => setAuthorizing(false));
  };
  const mismatch =
    props.requiredAccountKey !== undefined &&
    account !== null &&
    props.requiredAccountKey !== platformAccountKey(account);
  if (ready && !mismatch && account?.platformData) {
    return (
      <View key={platformAccountKey(account)} className="flex-1">
        {props.children(account, authorize)}
      </View>
    );
  }
  const fallback = (
    <PlatformFrame workspace={props.workspace}>
      {!ready ? (
        <AppActivityIndicator />
      ) : mismatch ? (
        <Text className="text-foreground">{gt`This item was opened under a different Convene authorization.`}</Text>
      ) : (
        <>
          <Text className="text-base text-foreground">
            {account
              ? gt`Authorize this phone to read messages and issues and mark messages as read.`
              : issue === "revoked"
                ? gt`Your Convene authorization has expired. Sign in again to continue.`
                : gt`Sign in to Convene to use messages and issues on this phone.`}
          </Text>
          {error || issue === "authorization" ? (
            <Text className="text-danger" accessibilityRole="alert">
              {error ?? gt`Could not complete Convene authorization.`}
            </Text>
          ) : null}
          <Button
            label={account ? gt`Authorize access` : gt`Sign in to Convene`}
            loading={authorizing}
            tone="primary"
            onPress={authorize}
          />
          {!account && (
            <Button
              label={gt`Convene account`}
              tone="text"
              onPress={() => openSettings(navigation, "SettingsConveneAccount")}
            />
          )}
        </>
      )}
    </PlatformFrame>
  );
  return props.fallbackHeader ? (
    <>
      {props.fallbackHeader}
      <ScreenContent surface="screen">{fallback}</ScreenContent>
    </>
  ) : (
    fallback
  );
}
