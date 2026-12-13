import { useGT } from "gt-react-native";
import type { AppBarMenu } from "../../../components/ui/AppBar.types";
import { isConveneMobileBuild } from "../../../lib/mobileBranding";
import { useSelectWorkspaceTab } from "./useSelectWorkspaceTab";

export function useConveneSessionMenu(filter?: AppBarMenu): AppBarMenu | null {
  const gt = useGT();
  const selectTab = useSelectWorkspaceTab();
  if (!isConveneMobileBuild) return null;
  return {
    title: gt`More`,
    icon: "ellipsis",
    items: [
      ...(filter ? [{ id: "thread-filters", title: filter.title, items: filter.items }] : []),
      {
        id: "workspace-pull-requests",
        title: gt`Pull requests`,
        onPress: () => selectTab("pullRequests"),
      },
      {
        id: "workspace-external-issues",
        title: gt`External issues`,
        onPress: () => selectTab("issues"),
      },
    ],
  };
}
