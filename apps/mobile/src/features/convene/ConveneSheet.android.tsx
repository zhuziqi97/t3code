import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { PaneSheet } from "../../components/ui/PaneSheet";
import { ScreenContent } from "../../components/ui/ScreenContent";
import type { SheetProps } from "../../components/ui/Sheet.types";

export function ConveneSheet(props: Pick<SheetProps, "title" | "onClose" | "children">) {
  const gt = useGT();
  const [isOpen, setIsOpen] = useState(true);
  return (
    <PaneSheet
      isOpen={isOpen}
      detents={[0.5, 0.9]}
      onDismiss={props.onClose}
      onNativeDismiss={props.onClose}
    >
      <View className="flex-row items-center gap-2 px-2">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Close`}
          onPress={() => setIsOpen(false)}
          className="size-[48px] items-center justify-center active:opacity-70"
        >
          <SymbolView name="xmark" size={20} tintColorClassName="accent-header-foreground" />
        </Pressable>
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          className="min-w-0 flex-1 font-t3-bold text-lg text-header-foreground"
        >
          {props.title}
        </Text>
      </View>
      <ScreenContent>{props.children}</ScreenContent>
    </PaneSheet>
  );
}
