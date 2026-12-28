import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useMachineBadge } from "../../components/ui/MachineBadge";
import { AppBar } from "../../components/ui/AppBar";
import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import { ConnectionStatusDot } from "../connection/ConnectionStatusDot";
import { useWorkspacePaneState } from "../layout/AdaptiveWorkspaceLayout";
import { pushSettingsPage } from "../settings/settings-navigation";

export interface DraftTarget {
  readonly disabled: boolean;
  readonly onChooseEnvironment: () => void;
}

export function useThreadMachine(environmentId: EnvironmentId, draft?: DraftTarget) {
  const gt = useGT();
  const navigation = useNavigation();
  const machine = useMachineBadge(environmentId);
  const item = {
    id: "thread-machine",
    title: draft ? gt`Choose computer` : gt`Connection details`,
    subtitle: machine.accessibilityLabel,
    icon: "desktopcomputer",
    disabled: draft?.disabled,
    onPress:
      draft?.onChooseEnvironment ??
      (() => pushSettingsPage(navigation, "SettingsEnvironmentDetail", { environmentId })),
  } satisfies AppBarMenuItem;
  return {
    machine,
    item,
    subtitleIcon: <ConnectionStatusDot state={machine.state} size={6} pulse={false} />,
  };
}

export function DraftFallbackHeader(props: {
  readonly environmentId: EnvironmentId;
  readonly draft: DraftTarget;
  readonly onBack: () => void;
}) {
  const gt = useGT();
  const { panes } = useWorkspacePaneState();
  const { machine, item, subtitleIcon } = useThreadMachine(props.environmentId, props.draft);
  return (
    <AppBar
      title={gt`New thread`}
      onBack={props.onBack}
      subtitle={machine.label}
      titleMenu={{ items: [item], paneWidth: panes.contentPaneWidth, subtitleIcon }}
    />
  );
}
