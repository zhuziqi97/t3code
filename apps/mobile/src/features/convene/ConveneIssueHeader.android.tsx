import { useGT, useMessages } from "gt-react-native";
import { Pressable } from "react-native";
import { AndroidHeaderIconButton } from "../../components/ui/AndroidScreenHeader.android";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { useSidebarToggle } from "../layout/useSidebarToggle";
import { CONVENE_ISSUES_LABEL } from "../layout/workspace/navigation-tab-order";

export function ConveneIssueHeader({
  onBack,
  title,
}: {
  readonly title?: string;
  readonly onBack: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { buttonSize, iconSize } = useAndroidControlSizing();
  const sidebarToggle = useSidebarToggle();
  return (
    <AppBar
      title={title ?? m(CONVENE_ISSUES_LABEL)}
      leading={
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt({ context: "Convene issue detail navigation" })`Back`}
            onPress={onBack}
            android_ripple={{ borderless: true, radius: buttonSize / 2 }}
            className="items-center justify-center"
            style={{ width: buttonSize, height: buttonSize }}
          >
            <SymbolView
              name="arrow.left"
              tintColorClassName="accent-header-foreground"
              type="monochrome"
              size={iconSize}
            />
          </Pressable>
          {sidebarToggle && (
            <AndroidHeaderIconButton
              accessibilityLabel={sidebarToggle.accessibilityLabel}
              icon={sidebarToggle.icon}
              onPress={sidebarToggle.onPress}
            />
          )}
        </>
      }
    />
  );
}
