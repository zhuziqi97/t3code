import { Platform, Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { segmentedControlColors } from "../../components/ui/segmentedControlColors";
import { useControlTheme } from "../../components/ui/useControlTheme";

export function useConveneSegmentColors() {
  const { colors, colorScheme, themeId } = useControlTheme();
  return segmentedControlColors(colors, colorScheme, "standalone", Platform.OS, themeId);
}

export function ConveneSegments<Value extends string>(props: {
  options: readonly {
    value: Value;
    label: string;
    count?: string;
    accessibilityLabel?: string;
  }[];
  selected?: Value;
  onSelect: (value: Value) => void;
}) {
  const { trackColor, selectedColor, selectedTextColor, mutedColor } = useConveneSegmentColors();
  return (
    <View className="min-w-0 flex-1 flex-row px-[3px]" accessibilityRole="tablist">
      <View
        pointerEvents="none"
        className="absolute inset-x-0 top-[5px] bottom-[5px] rounded-full"
        style={{ backgroundColor: trackColor }}
      />
      {props.options.map((option) => {
        const selected = option.value === props.selected;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="tab"
            accessibilityLabel={option.accessibilityLabel ?? option.label}
            accessibilityState={{ selected }}
            onPress={() => props.onSelect(option.value)}
            className="min-h-[44px] min-w-[44px] flex-1 justify-center rounded-full active:opacity-70 android:min-h-[48px] android:min-w-[48px]"
            style={option.count ? { flexGrow: 1.3, minWidth: 54 } : undefined}
          >
            <View className="min-h-[32px] flex-row flex-wrap content-center items-center justify-center gap-x-[3px] px-[2px] py-[2px]">
              {selected && (
                <View
                  pointerEvents="none"
                  className="absolute inset-0 rounded-full"
                  style={{ backgroundColor: selectedColor }}
                />
              )}
              <Text
                numberOfLines={1}
                className={
                  selected ? "shrink text-[13px] font-t3-bold" : "shrink text-[13px] font-t3-medium"
                }
                style={{ color: selected ? selectedTextColor : mutedColor }}
              >
                {option.label}
              </Text>
              {option.count !== undefined && (
                <Text
                  className="shrink-0 text-[11px] font-t3-semibold tabular-nums"
                  style={{ color: selected ? selectedTextColor : mutedColor }}
                >
                  {option.count}
                </Text>
              )}
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}
