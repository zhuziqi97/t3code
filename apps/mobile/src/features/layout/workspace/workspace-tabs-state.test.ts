import * as NodeModule from "node:module";
import { describe, expect, it, vi } from "vite-plus/test";
import { act, createElement, useContext, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { FabTopContext } from "../../home/FabScrollContext";
import { AndroidHomeFabLayout } from "../../home/AndroidHomeFab.android";
import {
  findAppBarMenuItem,
  menuActionsFromAppBarItems,
} from "../../../components/ui/menuActionItems";
import { WorkspaceRootScreen } from "./WorkspaceRootScreen.android";
import { buildConveneSessionMenu } from "./convene-session-menu";
import { createWorkspaceListHeaderItems } from "./workspace-list-header-items";
import { WorkspaceTabsContext } from "./WorkspaceTabsContext";
import {
  FLOATING_TABS,
  floatingTabsBarWidth,
  floatingTabsComposePosition,
  floatingTabsMetrics,
} from "./floating-workspace-tabs";
import {
  initialWorkspaceTabsState,
  workspaceTabsReducer,
  type WorkspaceTab,
  type WorkspaceTabsState,
} from "./workspace-tabs-state";

describe("workspace root navigation", () => {
  it("retains separate queries and positions across tabs, and cancels only the current search", () => {
    let state = initialWorkspaceTabsState();
    state = workspaceTabsReducer(state, { type: "scroll", tab: "threads", offset: 640 });
    state = workspaceTabsReducer(state, { type: "search" });
    state = workspaceTabsReducer(state, { type: "query", query: "keyboard" });
    state = workspaceTabsReducer(state, { type: "scroll", tab: "threads", offset: 160 });
    state = workspaceTabsReducer(state, { type: "expand" });
    state = workspaceTabsReducer(state, { type: "select", tab: "pullRequests" });
    expect(state.tabs.pullRequests.query).toBe("");
    state = workspaceTabsReducer(state, { type: "scroll", tab: "pullRequests", offset: 240 });
    state = workspaceTabsReducer(state, { type: "search" });
    state = workspaceTabsReducer(state, { type: "query", query: "navigation" });
    state = workspaceTabsReducer(state, { type: "select", tab: "threads" });
    expect(state.tabs.threads).toMatchObject({
      query: "keyboard",
      scrollOffset: 160,
      searchMode: "expanded",
    });
    state = workspaceTabsReducer(state, { type: "cancel" });
    expect(state.tabs.threads).toMatchObject({
      query: "",
      scrollOffset: 640,
      searchMode: "resting",
    });
    expect(state.tabs.pullRequests).toMatchObject({
      query: "navigation",
      scrollOffset: 240,
      searchMode: "active",
    });
  });
});

const mocks = vi.hoisted(() => ({
  convene: false,
  settingsOpen: false,
  split: false,
  floating: false,
  keyboardShowing: false,
  state: undefined as WorkspaceTabsState | undefined,
  openWorkspaceTab: (_tab: string) => {},
  backListeners: new Set<() => boolean>(),
  renderedViews: [] as Array<{
    readonly className?: string;
    readonly style: Record<string, unknown>;
  }>,
  renderedPressables: [] as Array<{
    readonly accessibilityLabel?: string;
    readonly style: Record<string, unknown>;
  }>,
}));

function flattenStyle(style: unknown): Record<string, unknown> {
  if (!style) return {};
  if (Array.isArray(style)) {
    return Object.assign({}, ...style.map((entry) => flattenStyle(entry)));
  }
  return typeof style === "object" ? { ...(style as Record<string, unknown>) } : {};
}

vi.mock("../../settings/appearance/AppearancePreferencesProvider", () => ({
  useAndroidFloatingTabs: () => mocks.floating,
  useAppearancePreferences: () => ({
    appearance: { baseFontSize: 16 },
    themeVariables: {
      "--color-primary": "#1b4ed8",
      "--color-primary-foreground": "#ffffff",
    },
  }),
}));
vi.mock("../../keyboard/useSoftKeyboardShowing", () => ({
  useSoftKeyboardShowing: () => mocks.keyboardShowing,
}));
vi.mock("react-native-reanimated", () => ({
  default: {
    View: ({ children }: { children: ReactNode }) => createElement("div", null, children),
  },
  LinearTransition: { duration: () => undefined },
}));
vi.mock("../../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => createElement("span", null, children),
}));
vi.mock("../../../state/workspace", () => ({
  useWorkspaceState: () => ({ state: { hasConnections: true } }),
}));
vi.mock("react-native", () => ({
  BackHandler: {
    addEventListener: (_event: string, listener: () => boolean) => {
      mocks.backListeners.add(listener);
      return { remove: () => mocks.backListeners.delete(listener) };
    },
  },
  I18nManager: { isRTL: false },
  Keyboard: { dismiss: () => undefined },
  Pressable: (props: {
    readonly accessibilityLabel?: string;
    readonly style?: unknown;
    readonly children?: ReactNode;
  }) => {
    mocks.renderedPressables.push({
      accessibilityLabel: props.accessibilityLabel,
      style: flattenStyle(props.style),
    });
    return createElement("button", null, props.children);
  },
  StyleSheet: { absoluteFill: {}, create: <T>(styles: T) => styles },
  useWindowDimensions: () => ({ width: 400, height: 800, fontScale: 1 }),
  View: (props: {
    readonly className?: string;
    readonly style?: unknown;
    readonly children?: ReactNode;
  }) => {
    mocks.renderedViews.push({
      className: props.className,
      style: flattenStyle(props.style),
    });
    return createElement("div", null, props.children);
  },
}));
vi.mock("react-native-safe-area-context", async () => {
  const { createContext, useContext } = await import("react");
  const Context = createContext({ top: 0, right: 0, bottom: 24, left: 0 });
  return {
    SafeAreaInsetsContext: Context,
    useSafeAreaInsets: () => useContext(Context),
  };
});
vi.mock("../AdaptiveWorkspaceLayout", () => ({
  useAdaptiveWorkspaceLayout: () => ({
    layout: { usesSplitView: mocks.split },
    startNewTask: () => undefined,
  }),
}));
vi.mock("@react-navigation/native", () => ({ useIsFocused: () => true }));
vi.mock("../adaptive-workspace-context", () => ({
  useAdaptiveWorkspaceLayout: () => ({ openWorkspaceTab: mocks.openWorkspaceTab }),
}));
vi.mock("./navigation-tabs", () => ({
  useEnabledNavigationTabs: () => ["threads", "pullRequests", "usage"],
}));
vi.mock("./WorkspaceTabsContext", async () => {
  const { createContext, useContext } = await import("react");
  const Context = createContext<{
    readonly dispatch: () => undefined;
    readonly bottomClearance?: number;
  } | null>(null);
  return {
    WorkspaceTabsContext: Context,
    useWorkspaceTabs: () => ({ state: mocks.state, dispatch: () => undefined }),
    useWorkspaceTabControls: () =>
      useContext(Context) ?? { dispatch: () => undefined, bottomClearance: 16 },
    useWorkspaceTabsSelector: <A>(select: (state: WorkspaceTabsState) => A) =>
      mocks.state ? select(mocks.state) : undefined,
  };
});
vi.mock("../../../lib/mobileBranding", () => ({
  get isConveneMobileBuild() {
    return mocks.convene;
  },
}));
vi.mock("./AndroidWorkspaceTabsProvider", () => ({
  useAndroidWorkspaceRoot: () => ({ settingsOpen: mocks.settingsOpen }),
}));
vi.mock("../../convene/ConveneInbox", () => ({ ConveneInbox: () => null }));
vi.mock("../../convene/ConveneIssues", () => ({ ConveneIssues: () => null }));
vi.mock("./WorkspaceExtraTab", () => ({
  WorkspaceExtraTab: function UsageProbe() {
    const [tab, setTab] = useState("Limits");
    return createElement("button", { onClick: () => setTab("Usage") }, tab);
  },
}));
vi.mock("../../../native/StackHeader", () => ({ NativeStackScreenOptions: () => null }));
vi.mock("../../../components/ui/AppBar", () => ({ AppBar: () => null }));
vi.mock("../WorkspaceEmptyDetail", () => ({ WorkspaceEmptyDetail: () => null }));
vi.mock("../../../components/ui/ScreenContent", () => ({
  ScreenContent: ({ children }: { children: ReactNode }) => createElement("div", null, children),
}));
vi.mock("../../../components/ui/useAndroidControlSizing", () => ({
  useAndroidControlSizing: () => ({ fabClearance: 64, iconSize: 24, scale: 1, fabSize: 56 }),
}));
vi.mock("../../home/HomeRouteScreen", () => ({ HomeRouteScreen: () => null }));
vi.mock("../../pull-requests/PullRequestFilterMenuContext", () => ({
  PullRequestFilterMenuProvider: ({ children }: { children: ReactNode }) =>
    createElement("div", null, children),
}));
vi.mock("../../pull-requests/PullRequestsScreen", () => ({ PullRequestsScreen: () => null }));
vi.mock("../../issues/IssuesScreen", () => ({ IssuesScreen: () => null }));
vi.mock("./ListSearchToolbar.android", () => ({ ListSearchToolbar: () => null }));
vi.mock("./AndroidWorkspaceNavigation", () => ({
  AndroidWorkspaceNavigation: () => null,
  FloatingWorkspaceTabs: () => null,
}));
vi.mock("./WorkspaceNoTabs", () => ({ WorkspaceNoTabs: () => null }));
vi.mock("../../../components/ui/Pane", () => ({ usePaneRole: () => "screen" }));
vi.mock("./AndroidWorkspaceSidebar.android", () => ({ AndroidWorkspaceSidebar: () => null }));
vi.mock("../../../components/ui/WorkspaceAppBar.android", () => ({
  WorkspaceAppBarScope: ({ children }: { children: ReactNode }) => children,
}));

function setup(split: boolean, floating: boolean, state = selected("usage")) {
  mocks.split = split;
  mocks.floating = floating;
  mocks.keyboardShowing = false;
  mocks.state = state;
  mocks.openWorkspaceTab = () => undefined;
  mocks.backListeners.clear();
  mocks.renderedViews.length = 0;
  mocks.renderedPressables.length = 0;
  const nodeRequire = NodeModule.createRequire(import.meta.url);
  const previousXmlExtension = nodeRequire.extensions[".xml"];
  nodeRequire.extensions[".xml"] = (module) => {
    module.exports = 1;
  };
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  return {
    [Symbol.dispose]: () => {
      if (previousXmlExtension) {
        nodeRequire.extensions[".xml"] = previousXmlExtension;
      } else {
        delete nodeRequire.extensions[".xml"];
      }
      mocks.convene = false;
      mocks.settingsOpen = false;
      vi.unstubAllGlobals();
    },
  };
}

function selected(tab: WorkspaceTab) {
  return workspaceTabsReducer(initialWorkspaceTabsState(), { type: "select", tab });
}

/** Android calls the newest listener first and stops at the first that handles Back. */
function pressBack() {
  return [...mocks.backListeners].reverse().some((listener) => listener());
}

it("Back from the Pulls tab returns to Threads instead of leaving the app", async () => {
  using _actEnvironment = setup(false, false, selected("pullRequests"));
  const opened: string[] = [];
  mocks.openWorkspaceTab = (tab) => opened.push(tab);
  const root = createRoot(document.createElement("div"));
  using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
  await act(async () => root.render(createElement(WorkspaceRootScreen)));

  expect(pressBack()).toBe(true);
  expect(opened).toEqual(["threads"]);
});

it("aligns split-view floating compose FAB with listPaneWidth and avoids doubling bottomClearance when nested disabled", async () => {
  using _actEnvironment = setup(true, true, selected("usage"));

  const paneWidth = 300;
  const expectedBarWidth = floatingTabsBarWidth(paneWidth, 0);
  const expectedMetrics = floatingTabsMetrics(4, 1, 56, expectedBarWidth);
  const expectedPosition = floatingTabsComposePosition(24, expectedMetrics.height, paneWidth);

  let observedClearance: number | undefined;
  let observedBottomInset: number | undefined;
  let observedFabTop: number | undefined;
  function Probe() {
    observedFabTop = useContext(FabTopContext);
    observedClearance = useContext(WorkspaceTabsContext)?.bottomClearance;
    observedBottomInset = useContext(SafeAreaInsetsContext)?.bottom;
    return null;
  }

  const root = createRoot(document.createElement("div"));
  using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
  await act(async () =>
    root.render(
      createElement(
        AndroidHomeFabLayout,
        {
          sidebar: true,
          paneWidth,
          reserveSafeAreaBottom: true,
          onStartNewTask: () => undefined,
        },
        createElement(
          AndroidHomeFabLayout,
          {
            disabled: true,
            reserveSafeAreaBottom: true,
            onStartNewTask: () => undefined,
          },
          createElement(Probe),
        ),
      ),
    ),
  );

  const expectedClearance = 24 + FLOATING_TABS.bottom + FLOATING_TABS.edge + expectedMetrics.height;
  const fabContainer = mocks.renderedViews.find((view) => view.className === "absolute");
  expect(fabContainer?.style).toEqual({
    ...expectedPosition,
    left: 0,
    width: paneWidth - FLOATING_TABS.edge,
    bottom: 24 + FLOATING_TABS.bottom,
    height: expectedMetrics.height,
  });
  expect(fabContainer?.style.right).toBeUndefined();
  expect(mocks.renderedPressables).toContainEqual(
    expect.objectContaining({
      accessibilityLabel: "New thread",
      style: expect.objectContaining({ right: 0, width: expectedMetrics.height }),
    }),
  );
  // Narrow split panes still keep enough outer width for the unscaled 56dp native FAB.
  expect(floatingTabsComposePosition(24, 48, 60)).toEqual({
    left: 0,
    width: 56,
    bottom: 24 + FLOATING_TABS.bottom,
  });
  expect(observedFabTop).toBe(24 + FLOATING_TABS.bottom + expectedMetrics.height);
  expect(observedClearance).toBe(expectedClearance);
  expect(observedBottomInset).toBe(expectedClearance);
});

it("hides the Android compose FAB while the soft keyboard is visible without dropping bottom clearance", async () => {
  using _actEnvironment = setup(true, true, selected("usage"));
  mocks.keyboardShowing = true;

  const paneWidth = 300;
  const expectedBarWidth = floatingTabsBarWidth(paneWidth, 0);
  const expectedMetrics = floatingTabsMetrics(4, 1, 56, expectedBarWidth);
  const expectedClearance = 24 + FLOATING_TABS.bottom + FLOATING_TABS.edge + expectedMetrics.height;

  let observedClearance: number | undefined;
  let observedBottomInset: number | undefined;
  let observedFabTop: number | undefined;
  function Probe() {
    observedFabTop = useContext(FabTopContext);
    observedClearance = useContext(WorkspaceTabsContext)?.bottomClearance;
    observedBottomInset = useContext(SafeAreaInsetsContext)?.bottom;
    return null;
  }

  const root = createRoot(document.createElement("div"));
  using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
  await act(async () =>
    root.render(
      createElement(
        AndroidHomeFabLayout,
        {
          sidebar: true,
          paneWidth,
          reserveSafeAreaBottom: true,
          onStartNewTask: () => undefined,
        },
        createElement(Probe),
      ),
    ),
  );

  expect(mocks.renderedViews.find((view) => view.className === "absolute")).toBeUndefined();
  expect(mocks.renderedPressables).toHaveLength(0);
  expect(observedFabTop).toBeUndefined();
  expect(observedClearance).toBe(expectedClearance);
  expect(observedBottomInset).toBe(expectedClearance);
});

it.each([false, true])(
  "C3 only offers compose on threads and restores it after settings (floating: %s)",
  async (floating) => {
    using _environment = setup(false, floating, selected("threads"));
    mocks.convene = true;
    const root = createRoot(document.createElement("div"));
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    async function visible(tab: WorkspaceTab, settingsOpen = false) {
      mocks.state = selected(tab);
      mocks.settingsOpen = settingsOpen;
      mocks.renderedPressables.length = 0;
      await act(async () =>
        root.render(
          createElement(AndroidHomeFabLayout, { paneWidth: 360, onStartNewTask: () => undefined }),
        ),
      );
      return mocks.renderedPressables.length > 0;
    }
    expect(await visible("threads")).toBe(true);
    expect(await visible("threads", true)).toBe(false);
    for (const tab of ["usage", "messages", "conveneIssues", "issues", "pullRequests"] as const)
      expect(await visible(tab)).toBe(false);
    expect(await visible("threads")).toBe(true);
  },
);

describe("Convene session overflow menu", () => {
  it("places Thread grouping below Filter threads and above PR/External issues on Android and iOS", () => {
    const onGroupByMachineChange = vi.fn();
    const onOpenPullRequests = vi.fn();
    const onOpenExternalIssues = vi.fn();
    const filter = {
      title: "Filter threads",
      icon: "line.3.horizontal.decrease.circle" as const,
      items: [{ id: "all", title: "All environments", selected: true, onPress: vi.fn() }],
    };

    const androidMenu = buildConveneSessionMenu({
      enabled: true,
      filter,
      grouping: { byProject: true, groupByMachine: false, onGroupByMachineChange },
      onOpenPullRequests,
      onOpenExternalIssues,
    });
    expect(androidMenu?.items.map((item) => item.id)).toEqual([
      "thread-filters",
      "thread-grouping",
      "workspace-pull-requests",
      "workspace-external-issues",
    ]);

    const androidActions = menuActionsFromAppBarItems(androidMenu!.items);
    expect(androidActions[1]).toMatchObject({
      id: "thread-grouping",
      title: "Thread grouping",
      subactions: [
        { id: "thread-grouping-project", title: "By project", state: "on" },
        { id: "thread-grouping-computer", title: "By computer", state: undefined },
      ],
    });
    findAppBarMenuItem(androidMenu!.items, "thread-grouping-computer")?.onPress();
    expect(onGroupByMachineChange).toHaveBeenCalledWith(true);

    const iosMenu = buildConveneSessionMenu({
      enabled: true,
      grouping: { byProject: false, groupByMachine: true, onGroupByMachineChange },
      onOpenPullRequests,
      onOpenExternalIssues,
    });
    expect(iosMenu?.items.map((item) => item.id)).toEqual([
      "thread-grouping",
      "workspace-pull-requests",
      "workspace-external-issues",
    ]);
    const iosItems = createWorkspaceListHeaderItems({
      filter: {
        accessibilityLabel: "Filter threads",
        icon: filter.icon,
        title: "Thread list options",
        items: filter.items,
      },
      more: iosMenu,
    });
    const moreItem = iosItems[1];
    expect(moreItem).toMatchObject({
      type: "menu",
      menu: {
        items: [
          {
            type: "submenu",
            label: "Thread grouping",
            items: [
              { type: "action", label: "No grouping", state: undefined },
              { type: "action", label: "By computer", state: "on" },
            ],
          },
          { type: "action", label: "Pull requests" },
          { type: "action", label: "External issues" },
        ],
      },
    });
    findAppBarMenuItem(iosMenu!.items, "thread-grouping-project")?.onPress();
    expect(onGroupByMachineChange).toHaveBeenCalledWith(false);

    const singleMachine = buildConveneSessionMenu({
      enabled: true,
      filter,
      grouping: null,
      onOpenPullRequests,
      onOpenExternalIssues,
    });
    expect(singleMachine?.items.map((item) => item.id)).toEqual([
      "thread-filters",
      "workspace-pull-requests",
      "workspace-external-issues",
    ]);
    expect(
      buildConveneSessionMenu({
        enabled: false,
        filter,
        grouping: null,
        onOpenPullRequests,
        onOpenExternalIssues,
      }),
    ).toBeNull();
  });
});
