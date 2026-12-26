import type { ConveneMobileWorkflow } from "@t3tools/contracts/conveneMobile";
import { View } from "react-native";
import { msg, useMessages } from "gt-react-native";

import { AppText as Text } from "../../components/ui/AppText";

export const WORKFLOW_LABELS = {
  TODO: msg({ context: "Convene issue workflow status" })`To do`,
  IN_PROGRESS: msg({ context: "Convene issue workflow status" })`In progress`,
  IN_REVIEW: msg({ context: "Convene issue workflow status" })`In review`,
  DONE: msg({ context: "Convene issue workflow status" })`Done`,
  CANCELLED: msg({ context: "Convene issue workflow status" })`Cancelled`,
} as const;

const WORKFLOW_COLORS = {
  TODO: "text-foreground-muted",
  IN_PROGRESS: "text-adaptive-blue-600-400",
  IN_REVIEW: "text-warning-foreground",
  DONE: "text-adaptive-emerald-700-300",
  CANCELLED: "text-foreground-muted",
} satisfies Record<ConveneMobileWorkflow, string>;

export function ConveneWorkflowStatus({
  status,
  showDot,
}: {
  status: ConveneMobileWorkflow;
  showDot?: boolean;
}) {
  const m = useMessages();
  const label = m(WORKFLOW_LABELS[status]);
  const color = WORKFLOW_COLORS[status];
  if (!showDot) return <Text className={`text-[13px] ${color}`}>{label}</Text>;
  return (
    <View className="flex-row items-center gap-[5px]">
      <Text accessible={false} className={`text-[8px] ${color}`}>
        ●
      </Text>
      <Text className={`font-t3-medium text-[12px] leading-[17px] ${color}`}>{label}</Text>
    </View>
  );
}
