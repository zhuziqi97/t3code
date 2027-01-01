import { useGT } from "gt-react-native";
import { Pressable, View, type StyleProp, type ViewStyle } from "react-native";
import Animated, { LinearTransition } from "react-native-reanimated";
import { SymbolView } from "./ui/AppSymbol";
import { AppText } from "./ui/AppText";
import { useAndroidControlSizing } from "./ui/useAndroidControlSizing";

const resize = LinearTransition.duration(180);

export function ScrollComposeButton(props: {
  readonly expanded: boolean;
  readonly onPress: () => void;
  readonly size?: number;
  readonly className?: string;
  readonly style?: StyleProp<ViewStyle>;
}) {
  const gt = useGT();
  const label = gt`New thread`;
  const { iconSize, fabSize } = useAndroidControlSizing();
  const size = props.size ?? fabSize;
  return (
    <View
      pointerEvents="box-none"
      className={props.className}
      style={[{ left: 20 }, props.style, { height: size }]}
    >
      <Animated.View
        pointerEvents="box-none"
        layout={resize}
        style={{ alignSelf: "flex-end", maxWidth: "100%" }}
      >
        <Pressable
          onPress={props.onPress}
          accessibilityRole="button"
          accessibilityLabel={label}
          android_ripple={{ foreground: true }}
          className="flex-row items-center justify-center gap-[12px] overflow-hidden rounded-[16px] bg-primary shadow-md"
          style={{
            right: 0,
            height: size,
            width: props.expanded ? undefined : size,
            paddingHorizontal: props.expanded ? 16 : 0,
          }}
        >
          <SymbolView
            name="square.and.pencil"
            size={iconSize}
            tintColorClassName="accent-primary-foreground"
            type="monochrome"
          />
          {props.expanded ? (
            <AppText
              textRole="footnote"
              numberOfLines={1}
              className="shrink font-t3-medium text-primary-foreground"
            >
              {label}
            </AppText>
          ) : null}
        </Pressable>
      </Animated.View>
    </View>
  );
}
