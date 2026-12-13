import type { ReactNode } from "react";
import { Pressable, View, useWindowDimensions } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { SymbolView, type AppSymbolName } from "../../../components/ui/AppSymbol";
import { cn } from "../../../lib/cn";

const STATUS_COLOR = {
  positive: "text-adaptive-emerald-700-300",
  warning: "text-warning-foreground",
  muted: "text-foreground-muted",
} as const;

export function ConveneSettingsRow(props: {
  label: string;
  description?: string;
  status?: { label: string; tone: keyof typeof STATUS_COLOR };
  pinnedLabel?: string;
  detail?: string;
  icon?: AppSymbolName;
  accessory?: ReactNode;
  onPress?: () => void;
  disabled?: boolean;
  expanded?: boolean;
  checked?: boolean;
  divider?: boolean;
  danger?: boolean;
  directAction?: boolean;
}) {
  const { fontScale } = useWindowDimensions();
  const description = fontScale >= 1.5 && props.detail ? props.detail : props.description;
  const content = (
    <>
      {props.icon && (
        <SymbolView name={props.icon} size={20} tintColorClassName="accent-icon-muted" />
      )}
      <View className="min-w-0 flex-1 gap-[2px]">
        <View className="flex-row items-center gap-2">
          <Text
            className={cn(
              "min-w-0 shrink text-[16px]",
              props.danger ? "text-danger-foreground" : "text-foreground",
            )}
          >
            {props.label}
          </Text>
          {props.pinnedLabel && (
            <SymbolView name="pin" size={13} tintColorClassName="accent-icon-muted" />
          )}
        </View>
        {(description || props.status) && (
          <Text className="text-[13px] text-foreground-muted">
            {description}
            {props.status && (
              <Text className={STATUS_COLOR[props.status.tone]}>
                {description ? " · " : ""}
                {props.status.label}
              </Text>
            )}
          </Text>
        )}
      </View>
      {props.detail && fontScale < 1.5 && (
        <Text
          numberOfLines={1}
          className="max-w-[38%] shrink text-right text-[13px] text-foreground-muted"
        >
          {props.detail}
        </Text>
      )}
      {props.accessory}
      {props.onPress && props.checked === undefined && !props.danger && !props.directAction && (
        <SymbolView
          name={
            props.expanded === undefined
              ? "chevron.right"
              : props.expanded
                ? "chevron.up"
                : "chevron.down"
          }
          size={14}
          tintColorClassName="accent-chevron"
        />
      )}
    </>
  );
  const className = cn(
    "min-h-[50px] flex-row items-center gap-3 px-[16px] py-[6px]",
    (description || props.status) && "min-h-[66px]",
    props.divider && "border-b border-border-subtle",
    props.disabled && "opacity-50",
  );
  return props.onPress ? (
    <Pressable
      accessibilityRole={props.checked === undefined ? "button" : "switch"}
      accessibilityLabel={[
        props.label,
        props.pinnedLabel,
        props.description,
        props.status?.label,
        props.detail,
      ]
        .filter(Boolean)
        .join(", ")}
      accessibilityState={{
        disabled: props.disabled,
        expanded: props.expanded,
        checked: props.checked,
      }}
      className={cn(className, "active:bg-subtle")}
      onPress={props.onPress}
      disabled={props.disabled}
    >
      {content}
    </Pressable>
  ) : (
    <View className={className}>{content}</View>
  );
}
