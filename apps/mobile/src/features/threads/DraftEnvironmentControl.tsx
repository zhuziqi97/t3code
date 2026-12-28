import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";
import { AppText } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { MachineBadge, useMachineAccessibilityLabel } from "../../components/ui/MachineBadge";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { pushSettingsPage } from "../settings/settings-navigation";

export interface DraftTarget {
  readonly disabled: boolean;
  readonly onChooseEnvironment: () => void;
}

export function ThreadEnvironmentControl(props: {
  readonly environmentId: EnvironmentId;
  readonly draft?: DraftTarget;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const overlap = useBarOverlap();
  const machine = useMachineAccessibilityLabel(props.environmentId);
  const action = props.draft ? gt`Choose computer` : gt`Connection details`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${action}, ${machine}`}
      accessibilityState={{ disabled: Boolean(props.draft?.disabled) }}
      disabled={props.draft?.disabled}
      onPress={
        props.draft?.onChooseEnvironment ??
        (() =>
          pushSettingsPage(navigation, "SettingsEnvironmentDetail", {
            environmentId: props.environmentId,
          }))
      }
      style={{ top: overlap, zIndex: 1, minHeight: 48 }}
      className="justify-center bg-screen px-4 py-2 android:bg-header active:opacity-65"
    >
      <View
        className="flex-row items-center justify-center gap-2"
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {props.draft ? (
          <AppText
            textRole="label"
            className="max-w-[40%] text-foreground-muted"
            numberOfLines={1}
          >{gt`Target computer`}</AppText>
        ) : null}
        <MachineBadge environmentId={props.environmentId} />
        <SymbolView name="chevron.right" size={11} tintColorClassName="accent-icon-muted" />
      </View>
    </Pressable>
  );
}
