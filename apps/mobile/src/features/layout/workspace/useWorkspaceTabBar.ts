import { msg, useGT, useMessages } from "gt-react-native";
import { Platform } from "react-native";

import { isConveneMobileBuild } from "../../../lib/mobileBranding";
import { useConveneInboxBadge } from "../../connection/conveneAccount";
import {
  CONVENE_NAVIGATION_TABS,
  overflowNavigationTabs,
  selectedConveneTab,
  selectedNavigationTab,
  visibleNavigationTabs,
  type NavigationTab,
} from "./navigation-tab-order";
import {
  useNavigationTabOrder,
  useHiddenNavigationTabs,
  WORKSPACE_TAB_LABELS,
} from "./navigation-tabs";

const BAR_LABELS = {
  ...WORKSPACE_TAB_LABELS,
  threads:
    Platform.OS === "android" && !isConveneMobileBuild
      ? msg({ context: "navigation tab, list of chat threads" })`Chats`
      : WORKSPACE_TAB_LABELS.threads,
  settings: msg("Settings"),
};

export function useWorkspaceTabBar(selected: NavigationTab, settingsOpen: boolean, capacity = 4) {
  const gt = useGT();
  const m = useMessages();
  const order = useNavigationTabOrder();
  const hidden = useHiddenNavigationTabs();
  const primaryTabs: readonly NavigationTab[] = isConveneMobileBuild
    ? CONVENE_NAVIGATION_TABS
    : visibleNavigationTabs(order, hidden, capacity);
  const tabs = [...primaryTabs, "settings" as const];
  const title = (tab: NavigationTab | "settings") => m(BAR_LABELS[tab]);
  const tabTitles = Object.fromEntries(tabs.map((tab) => [tab, title(tab)]));
  const messageBadge = useConveneInboxBadge();
  return {
    tabs,
    primaryTabs,
    overflow: isConveneMobileBuild ? undefined : overflowNavigationTabs(order, hidden)[0],
    selectedTab: isConveneMobileBuild
      ? selectedConveneTab(selected, settingsOpen)
      : selectedNavigationTab(order, selected, settingsOpen, hidden, capacity),
    tabTitles,
    iosTitles: isConveneMobileBuild ? tabTitles : undefined,
    messageBadge,
    messageBadgeDescription: messageBadge ? gt`Unread messages: ${{ count: messageBadge }}` : "",
  };
}
