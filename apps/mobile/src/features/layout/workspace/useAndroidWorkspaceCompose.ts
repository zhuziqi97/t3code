import { isConveneMobileBuild } from "../../../lib/mobileBranding";
import { useAndroidWorkspaceRoot } from "./AndroidWorkspaceTabsProvider";
import { useWorkspaceTabsSelector } from "./WorkspaceTabsContext";

export function useAndroidWorkspaceCompose() {
  const settingsOpen = useAndroidWorkspaceRoot()?.settingsOpen;
  const threads = useWorkspaceTabsSelector((state) => state.selectedTab === "threads");
  return !isConveneMobileBuild || (!settingsOpen && threads === true);
}
