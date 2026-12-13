import { Pressable } from "react-native";
import { AppText } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { useActiveNewTask } from "../../../state/active-new-task";
import { Toolbar } from "../../../components/ui/Toolbar";
import { useControlTheme } from "../../../components/ui/useControlTheme";
import { NAVIGATION_TAB_ICONS } from "./navigation-tabs";
import { useWorkspaceTabBar } from "./useWorkspaceTabBar";
import { useWorkspaceTabs } from "./WorkspaceTabsContext";
import { useSelectWorkspaceTab } from "./useSelectWorkspaceTab";
import { useFloatingWorkspaceTabs, useSidebarWorkspaceTabs } from "./useSystemWorkspaceTabBar";
import { useWorkspaceCompose } from "./useWorkspaceCompose";

const PULL_REQUEST_ICON = require("../../../../assets/icons/pull-request.png");
const ISSUE_ICON = require("../../../../assets/icons/issue.png");

export function WorkspaceTabToolbarButtons() {
  const workspace = useWorkspaceTabs()!;
  const {
    primaryTabs,
    selectedTab: selected,
    tabTitles,
    messageBadge,
    messageBadgeDescription,
  } = useWorkspaceTabBar(workspace.state.selectedTab, workspace.settingsOpen);
  const selectTab = useSelectWorkspaceTab();
  const { colors } = useControlTheme();
  const selectedTint = colors["--color-primary"];
  return (
    <>
      {primaryTabs.map((tab) =>
        tab === "messages" ? (
          <Toolbar.Custom key={tab}>
            <Pressable
              accessibilityRole="tab"
              accessibilityState={{ selected: selected === tab }}
              accessibilityLabel={messageBadgeDescription || tabTitles[tab]!}
              className="size-[44px] items-center justify-center active:opacity-70"
              onPress={() => selectTab(tab)}
            >
              <SymbolView
                name={NAVIGATION_TAB_ICONS[tab]}
                size={22}
                tintColor={selected === tab ? selectedTint : colors["--color-foreground"]}
              />
              {messageBadge && (
                <AppText className="absolute right-0 top-0 min-w-4 rounded-full bg-danger px-1 text-center text-[10px] font-t3-semibold text-danger-foreground">
                  {messageBadge}
                </AppText>
              )}
            </Pressable>
          </Toolbar.Custom>
        ) : (
          <Toolbar.Button
            key={tab}
            identifier={`workspace-tab-${tab}`}
            accessibilityLabel={tabTitles[tab]!}
            icon={
              tab === "pullRequests"
                ? { type: "image", source: PULL_REQUEST_ICON, tinted: true }
                : tab === "issues"
                  ? { type: "image", source: ISSUE_ICON, tinted: true }
                  : NAVIGATION_TAB_ICONS[tab]
            }
            tintColor={selected === tab ? selectedTint : undefined}
            onPress={() => selectTab(tab)}
          />
        ),
      )}
      <Toolbar.Button
        identifier="workspace-tab-settings"
        accessibilityLabel={tabTitles.settings!}
        icon="gearshape"
        tintColor={selected === "settings" ? selectedTint : undefined}
        onPress={() => selectTab("settings")}
      />
    </>
  );
}

export function useSectionHeaderCompose() {
  const sidebarTabs = useSidebarWorkspaceTabs();
  const floatingTabs = useFloatingWorkspaceTabs();
  const compose = useWorkspaceCompose();
  const activeNewTask = useActiveNewTask();
  return compose !== null && sidebarTabs !== "picker" && !floatingTabs && activeNewTask === null
    ? compose
    : null;
}

export function WorkspaceSectionToolbar({
  showCompose = true,
}: {
  readonly showCompose?: boolean;
}) {
  const sidebarTabs = useSidebarWorkspaceTabs();
  const compose = useSectionHeaderCompose();
  return (
    <>
      {showCompose && compose !== null ? (
        <Toolbar placement="right">
          <Toolbar.Button
            identifier="workspace-compose"
            accessibilityLabel={compose.label}
            icon="square.and.pencil"
            onPress={compose.onPress}
            separateBackground
          />
        </Toolbar>
      ) : null}
      {sidebarTabs === "toolbar" ? (
        <Toolbar placement="bottom">
          <WorkspaceTabToolbarButtons />
        </Toolbar>
      ) : null}
    </>
  );
}
