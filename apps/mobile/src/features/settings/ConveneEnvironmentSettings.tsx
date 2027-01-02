import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import {
  connectionRoutes,
  connectionStatusTitle,
  isConveneRoute,
  isLearned,
} from "@t3tools/client-runtime/connection";
import { conveneComputerDirectory } from "@t3tools/client-runtime/convene-computer-directory";
import { useGT, useMessages } from "gt-react-native";
import { Fragment, useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { ListSection } from "../../components/ui/ListSection";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { environmentCatalog } from "../../connection/catalog";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { useRemoteConnectionStatus } from "../../state/use-remote-environment-registry";
import { ConveneAccountNotice } from "../connection/ConveneHandoffRouteScreen";
import { PullRequestRoutingSettings } from "../connection/PullRequestRoutingSettings";
import {
  refreshConvene,
  retryConveneRunner,
  setConveneRunnerPreference,
  setConveneRunnerGrant,
  useConveneAccount,
} from "../connection/conveneAccount";
import { conveneComputerStatus } from "../connection/conveneComputers";
import { formatConveneTimestamp } from "../convene/formatConveneTimestamp";
import { ConveneSettingsRow } from "./components/ConveneSettingsRow";
import { SettingsScreen } from "./components/SettingsScreen";

export function ConveneEnvironmentSettings() {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const state = useConveneAccount();
  const { entries } = useAtomValue(environmentCatalog.catalogValueAtom);
  const { connectedEnvironments } = useRemoteConnectionStatus();
  const [filter, setFilter] = useState("");
  const [failed, setFailed] = useState(false);
  const [updating, setUpdating] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  const local = connectedEnvironments.filter(({ environmentId }) => {
    const entry = entries.get(environmentId);
    return (
      entry &&
      connectionRoutes(entry).some(
        (route) =>
          route.target._tag === "BearerConnectionTarget" &&
          !isConveneRoute(route) &&
          !isLearned(route),
      )
    );
  });
  const { accountComputers: computers, standaloneEnvironments: standaloneLocal } =
    conveneComputerDirectory({
      runners: state.runners,
      verifiedConnections: state.relays,
      preferences: state.account?.preferences,
      savedEnvironments: local,
    });
  const query = filter.trim().toLocaleLowerCase(locale);
  const matches = (name: string) => name.toLocaleLowerCase(locale).includes(query);
  const visible = computers.filter(({ runner }) => matches(runner.name));
  const visibleLocal = standaloneLocal.filter(({ environmentLabel }) => matches(environmentLabel));
  const showSearch = computers.length + standaloneLocal.length > 1 || filter !== "";
  const off = gt({ context: "environment is switched off" })`Off`;
  const refresh = () => {
    setFailed(false);
    void refreshConvene().catch(() => setFailed(true));
  };
  const update = async (runnerId: string, change: { pinned?: boolean; disabled?: boolean }) => {
    setFailed(false);
    setUpdating(runnerId);
    try {
      await setConveneRunnerPreference(runnerId, change);
    } catch {
      setFailed(true);
    }
    setUpdating(null);
  };

  return (
    <SettingsScreen
      title={gt`My computers`}
      search={
        showSearch
          ? { value: filter, onChangeText: setFilter, placeholder: gt`Filter computers` }
          : undefined
      }
      refresh={
        state.account
          ? {
              accessibilityLabel: gt`Refresh computers`,
              onPress: refresh,
              disabled: state.refreshing,
            }
          : undefined
      }
      actions={[
        {
          accessibilityLabel: gt`Add environment`,
          icon: "plus",
          onPress: () => navigation.navigate("SettingsEnvironmentNew"),
        },
      ]}
    >
      <ScrollView
        alwaysBounceVertical
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-3 px-[16px] pt-2"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
        refreshControl={
          state.account ? (
            <RefreshControl refreshing={state.refreshing} onRefresh={refresh} />
          ) : undefined
        }
      >
        <ConveneAccountNotice issue={failed ? "operation" : state.issue} />
        {state.account && computers.length === 0 && (
          <Text className="px-2 py-2 text-foreground-muted">
            {state.issue === "network" || state.issue === "unavailable"
              ? gt`Refresh to try loading your computers again.`
              : state.refreshing || !state.runnersLoaded
                ? gt`Loading computers…`
                : gt`Link a computer to this Convene account from C3 Code on that computer.`}
          </Text>
        )}
        {query && visible.length + visibleLocal.length === 0 ? (
          <Text className="px-2 py-2 text-foreground-muted">{gt`No matching computers.`}</Text>
        ) : null}
        {state.account && visible.length > 0 && (
          // oxlint-disable-next-line t3code/no-untranslated-copy -- Convene is a product name.
          <ListSection title="Convene">
            {visible.map((computer, index) => {
              const { runner, environmentId, pinned, enabled } = computer;
              const runnerId = runner.runner_id;
              const key = JSON.stringify([
                state.account?.base,
                state.account?.identity.device_id,
                runnerId,
              ]);
              const selected = expanded === key;
              const diagnosis = conveneComputerStatus(state, runnerId, runner);
              const status =
                diagnosis === "disabled"
                  ? off
                  : runner.preauth === null
                    ? runner.preauth_status === "READY"
                      ? gt`Authorization required`
                      : runner.preauth_status === "UNSUPPORTED"
                        ? gt`Update C3 Code on this computer to allow access.`
                        : gt`Reconnect this computer to Convene, then refresh.`
                    : diagnosis === "not-connected" || diagnosis === "alternate"
                      ? gt`Not connected`
                      : diagnosis === "denied"
                        ? gt`Access denied. Select Reconnect to try again.`
                        : diagnosis === "network"
                          ? gt`Network connection failed`
                          : typeof diagnosis === "number"
                            ? gt`Connection unavailable (HTTP ${{ status: diagnosis }})`
                            : diagnosis === "unavailable"
                              ? gt`Connection unavailable`
                              : diagnosis === "online"
                                ? gt`Online`
                                : diagnosis === "reconnecting"
                                  ? gt`Reconnecting…`
                                  : gt`Connecting…`;
              const degraded =
                diagnosis === "denied" ||
                diagnosis === "network" ||
                diagnosis === "unavailable" ||
                typeof diagnosis === "number";
              const detailsId = environmentId && entries.has(environmentId) ? environmentId : null;
              const lastSeenAt = runner.last_seen_at ?? state.observedOnlineAt.get(runnerId);
              const lastSeen = lastSeenAt ? formatConveneTimestamp(lastSeenAt, locale) : null;
              const tone = diagnosis === "online" ? "positive" : degraded ? "warning" : "muted";
              return (
                <Fragment key={key}>
                  <ConveneSettingsRow
                    icon="desktopcomputer"
                    label={runner.name}
                    status={{ label: status, tone }}
                    pinnedLabel={pinned ? gt`Pinned` : undefined}
                    expanded={selected}
                    divider={selected || index < visible.length - 1}
                    onPress={() => setExpanded(selected ? null : key)}
                  />
                  {selected && (
                    <View
                      className={
                        index < visible.length - 1
                          ? "bg-subtle border-b border-border-subtle"
                          : "bg-subtle"
                      }
                    >
                      {(runner.preauth ||
                        (runner.preauth === null && runner.preauth_status === "READY")) && (
                        <ConveneSettingsRow
                          label={runner.preauth ? gt`Revoke access` : gt`Allow access`}
                          divider
                          directAction
                          disabled={state.refreshing || updating !== null}
                          onPress={() => {
                            setUpdating(runnerId);
                            setFailed(false);
                            void setConveneRunnerGrant(runnerId, !runner.preauth)
                              .catch(() => setFailed(true))
                              .finally(() => setUpdating(null));
                          }}
                        />
                      )}
                      {enabled && runner.preauth !== null && diagnosis !== "online" && (
                        <ConveneSettingsRow
                          label={gt`Reconnect`}
                          divider
                          directAction
                          onPress={() => {
                            setFailed(false);
                            void retryConveneRunner(runnerId)?.catch(() => setFailed(true));
                          }}
                          disabled={state.refreshing}
                          icon="arrow.clockwise"
                        />
                      )}
                      <ConveneSettingsRow
                        label={gt`Convene connection`}
                        divider
                        checked={enabled}
                        onPress={() => void update(runnerId, { disabled: enabled })}
                        disabled={updating !== null}
                        accessory={
                          <View
                            pointerEvents="none"
                            importantForAccessibility="no-hide-descendants"
                            accessibilityElementsHidden
                          >
                            <ThemedSwitch
                              accessibilityLabel={gt`Convene connection`}
                              value={enabled}
                              disabled={updating !== null}
                            />
                          </View>
                        }
                      />
                      <ConveneSettingsRow
                        icon="pin"
                        label={pinned ? gt`Unpin computer` : gt`Pin computer`}
                        directAction
                        onPress={() => void update(runnerId, { pinned: !pinned })}
                        disabled={updating !== null}
                        divider={Boolean(runner.client_version || lastSeen || detailsId)}
                      />
                      {runner.client_version && (
                        <ConveneSettingsRow
                          label={gt`Version`}
                          detail={runner.client_version}
                          divider={Boolean(lastSeen || detailsId)}
                        />
                      )}
                      {lastSeen && (
                        <ConveneSettingsRow
                          label={
                            runner.last_seen_at ? gt`Last seen` : gt`Last seen online on this phone`
                          }
                          description={lastSeen}
                          divider={Boolean(detailsId)}
                        />
                      )}
                      {detailsId && (
                        <ConveneSettingsRow
                          label={gt`Connection details`}
                          onPress={() =>
                            navigation.navigate("SettingsEnvironmentDetail", {
                              environmentId: detailsId,
                            })
                          }
                        />
                      )}
                    </View>
                  )}
                </Fragment>
              );
            })}
          </ListSection>
        )}
        {visibleLocal.length > 0 && (
          <ListSection title={gt`Other computers`}>
            {visibleLocal.map((environment, index) => {
              const status = environment.isEnabled
                ? connectionStatusTitle(
                    {
                      phase: environment.connectionState,
                      error: environment.connectionError,
                      traceId: environment.connectionErrorTraceId,
                    },
                    m,
                  )
                : off;
              return (
                <ConveneSettingsRow
                  key={environment.environmentId}
                  icon="desktopcomputer"
                  label={environment.environmentLabel}
                  status={{
                    label: status,
                    tone:
                      environment.isEnabled && environment.connectionState === "connected"
                        ? "positive"
                        : "muted",
                  }}
                  pinnedLabel={environment.isPinned ? gt`Pinned` : undefined}
                  divider={index < visibleLocal.length - 1}
                  onPress={() =>
                    navigation.navigate("SettingsEnvironmentDetail", {
                      environmentId: environment.environmentId,
                    })
                  }
                />
              );
            })}
          </ListSection>
        )}
        {!state.account && state.ready && (
          <ListSection>
            <ConveneSettingsRow
              icon="person.crop.circle"
              label={gt`Sign in with Convene`}
              onPress={() => navigation.navigate("SettingsConveneAccount")}
            />
          </ListSection>
        )}
        <PullRequestRoutingSettings />
      </ScrollView>
    </SettingsScreen>
  );
}
