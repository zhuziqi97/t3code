import { useMessages } from "gt-react-native";

import type { AppBarMenu } from "../../../components/ui/AppBar.types";
import { isConveneMobileBuild } from "../../../lib/mobileBranding";
import { useWorkspaceState } from "../../../state/workspace";
import { useThreadListShelfPreferences } from "../../threads/use-thread-list-shelf-preferences";
import { buildConveneSessionMenu } from "./convene-session-menu";
import { useSelectWorkspaceTab } from "./useSelectWorkspaceTab";

export function useConveneSessionMenu(filter?: AppBarMenu): AppBarMenu | null {
  const m = useMessages();
  const selectTab = useSelectWorkspaceTab();
  const { environments } = useWorkspaceState();
  const { loaded, boringSidebarEnabled, groupByMachine, setGroupByMachine } =
    useThreadListShelfPreferences();
  const enabledEnvironmentCount = environments.filter(
    (environment) => environment.isEnabled,
  ).length;
  return buildConveneSessionMenu(
    {
      enabled: isConveneMobileBuild,
      ...(filter ? { filter } : {}),
      grouping:
        loaded && enabledEnvironmentCount > 1
          ? {
              byProject: boringSidebarEnabled,
              groupByMachine,
              onGroupByMachineChange: setGroupByMachine,
            }
          : null,
      onOpenPullRequests: () => selectTab("pullRequests"),
      onOpenExternalIssues: () => selectTab("issues"),
    },
    m,
  );
}
