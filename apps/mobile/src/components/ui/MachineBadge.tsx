import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import { useMessages } from "gt-react-native";
import { View } from "react-native";

import { ConnectionStatusDot } from "../../features/connection/ConnectionStatusDot";
import { useEnvironmentPresentation } from "../../state/presentation";
import { EnvironmentMachineSymbol } from "../EnvironmentMachineSymbol";
import { machineBadgeStatus } from "./machineBadgeStatus";
import { AppText } from "./AppText";

export function useMachineBadge(environmentId: EnvironmentId) {
  const resolve = useMessages();
  const { presentation } = useEnvironmentPresentation(environmentId);
  return {
    ...machineBadgeStatus(presentation, resolve),
    kind: resolveEnvironmentMachineKind(presentation?.serverConfig ?? null),
  };
}

export function useMachineAccessibilityLabel(environmentId: EnvironmentId): string {
  return useMachineBadge(environmentId).accessibilityLabel;
}

export function MachineBadge(props: {
  readonly environmentId: EnvironmentId;
  readonly compact?: boolean;
  readonly maxWidth?: number;
}) {
  const { label, accessibilityLabel, kind, state } = useMachineBadge(props.environmentId);
  return (
    <View
      accessible
      accessibilityLabel={accessibilityLabel}
      className="min-w-0 shrink flex-row items-center gap-1"
      style={{ maxWidth: props.maxWidth }}
    >
      <View
        className="flex-row items-center"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <EnvironmentMachineSymbol kind={kind} size={14} tintColorClassName="accent-icon-muted" />
        <ConnectionStatusDot state={state} size={6} pulse={false} />
      </View>
      {!props.compact && (
        <AppText className="shrink text-xs font-t3-medium text-foreground-muted" numberOfLines={1}>
          {label}
        </AppText>
      )}
    </View>
  );
}
