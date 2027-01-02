import { isConveneMobileBuild } from "./lib/mobileBranding";
import {
  resumeConveneAuthLink,
  readConveneSharingIdentity,
  startConveneAccount,
  takeConveneHomeLanding,
  useConveneAccount,
} from "./features/connection/conveneAccount";
import { handleConvenePush, startConvenePush } from "./features/connection/convenePush";
import { installPermissionUpdateNotice } from "./features/connection/permissionUpdateNotice";
import { installComposerAttachmentUploads } from "./state/composer-attachment-uploads";
import { installThreadOutboxDelivery } from "./state/threadOutboxDelivery";
import * as Linking from "expo-linking";
import * as SplashScreen from "expo-splash-screen";
import * as SecureStore from "expo-secure-store";
import { requireNativeModule } from "expo";
import { getMessages, msg, useLocale, useGT } from "gt-react-native";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Alert, AppState, Platform, StatusBar } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";
import {
  CommonActions,
  createPathConfigForStaticNavigation,
  createStaticNavigation,
  getActionFromState,
  getStateFromPath,
  type NavigationAction,
  type NavigationState,
} from "@react-navigation/native";
import * as Function from "effect/Function";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { managedRelaySessionAtom } from "@t3tools/client-runtime/relay";
import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";

import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { ProjectChipIconRasterizer } from "./native/ProjectChipIconImages";
import { ThreadArrangementHost } from "./features/threads/ThreadArrangementSheet";
import * as Dialog from "./components/ui/Dialog";
import { useAuth } from "@clerk/expo";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { subscribeMovedThreadDrafts } from "@t3tools/client-runtime/state/peerLinks";
import { environmentCatalog } from "./connection/catalog";
import { AccountSheetHost } from "./features/layout/account-presentation";
import { CloudAuthProvider } from "./features/cloud/CloudAuthProvider";
import { prepareNativeShowcaseCapture } from "./features/showcase/nativeShowcaseScene";
import { installShowcaseCapture } from "./features/showcase/ShowcaseCaptureCoordinator";
import {
  presentPendingIncomingShare,
  pruneIncomingShareImports,
  startIncomingShareInbox,
} from "./features/sharing/IncomingShareProvider";
import {
  installAgentNotificationNavigation,
  setAgentNotificationPathname,
} from "./features/agent-awareness/notificationNavigation";
import {
  installAppShortcuts,
  republishAppShortcuts,
  recordAppShortcutNavigationState,
} from "./features/shortcuts/appShortcutsRuntime";
import {
  AppearancePreferencesProvider,
  installAppearanceRuntime,
  useAppearancePreferences,
} from "./features/settings/appearance/AppearancePreferencesProvider";
import { installAgentThreadRowLayout } from "./features/threads/agentThreadRowLayout";
import { RootStack, rootPathnameFromState, workspaceLocationFromState } from "./Stack";
import { I18nProvider } from "./i18n/I18nProvider";
import {
  installMobileAiSharing,
  revokeMobileAiSharing,
  SHARING_DENIED_MESSAGE,
} from "@t3tools/client-runtime/mobile-ai-sharing";
import { serverEnvironment } from "./state/server";
import { appAtomRegistry } from "./state/atom-registry";
import { environmentSession } from "./state/session";
import {
  moveComposerDraftContent,
  subscribeComposerDraftModelReconciliation,
  unsentComposerDraftKeysAtom,
} from "./state/use-composer-drafts";
import {
  environmentThreadShells,
  foregroundReturnsAtom,
  installIdleThreadPages,
  threadEnvironment,
} from "./state/threads";
import { environmentShell, shellCachesReadAtom } from "./state/shell";
import { OverlayPortalHost } from "./components/ui/OverlayPortal";
import { useControlTheme } from "./components/ui/useControlTheme";
import { preloadWelcomeArt } from "./components/ui/WelcomeIntro";
import {
  consumeInitialAppURL,
  restoreDraftLinkState,
  shouldHandleAppLink,
  takeCachedAndroidNotificationPath,
} from "./lib/appLinking";
import { consumeAndroidLaunchIntent } from "./native/androidLaunchIntent";
import { hasCloudPublicConfig } from "./features/cloud/publicConfig";
import { WelcomeAfterSignOut } from "./features/connection/WelcomeRouteScreen";
import { takeScheduledTaskNewLink } from "./features/settings/scheduled-task-editor-state";
import {
  pairingFormLinkAction,
  startDevAutoConnect,
  withoutPairingTarget,
} from "./features/connection/devAutoConnect";
import {
  resolvePendingNewTaskPromptLink,
  takeNewTaskPromptLink,
} from "./features/prompt-links/newTaskPromptLink";
import {
  resolvePendingThreadPromptLink,
  takeThreadPromptLink,
} from "./features/prompt-links/threadPromptLink";
import {
  disposeOnFoundationReplace,
  type FoundationHotModule,
} from "./lib/foundation-fast-refresh";
import {
  holdLaunchSplashForWelcome,
  launchSplashWelcomeHeld,
  markLaunchSplashHidden,
  useLaunchSplashWelcomeHeld,
} from "./lib/launch-splash";
import { useMobileNavigationTheme } from "./lib/useMobileNavigationTheme";
import { installUiRuntimeMemoryWarningGc } from "./lib/useUiRuntimeMemoryWarningGc";
import { SubscriptionUsageCoordinator } from "./widgets/SubscriptionUsageCoordinator";
import { ConnectDeviceApprovalCoordinator } from "./features/connection/ConnectDeviceApprovalCoordinator";
import { installSubscriptionUsageRefresh } from "./widgets/useSubscriptionUsage";
import { GlobalVoiceInputControl } from "./features/voice-input/GlobalVoiceInputControl";
import {
  launchSplashHomeRowsPending,
  settleLaunchSplashHomeRows,
  splashCanHide,
  useLaunchSplashHomeRowsPending,
} from "./features/home/home-launch-splash";
import {
  openSettings,
  restoreSettingsLinkState,
  settingsLinkAction,
} from "./features/settings/settings-navigation";
import {
  hydrateWorkspaceSelections,
  launchWorkspaceURL,
  markWorkspaceThreadReopened,
  recordWorkspaceSelections,
  settingsLinkPage,
} from "./features/layout/workspace/workspace-selection-store";
import { workspaceDetailLinkAction } from "./features/layout/workspace/workspace-detail-selection";
import { NativeLayoutMetricsProvider } from "./native/native-layout-metrics";
import {
  attachRootNavigation,
  flushRootNavigationQueue,
  linkToRootPath,
  rootNavigationRef,
  whenRootNavigationReady,
} from "./lib/rootNavigation";
import { pruneNewTaskFlowStates } from "./features/threads/new-task-flow-state";
import { pruneNewTaskBranchCheckouts } from "./features/threads/NewTaskDraftRouteScreen";
import { installAppUpdateChecks } from "./features/updates/app-updates";
import { ConveneAndroidUpdateProvider } from "./features/updates/ConveneAndroidUpdateProvider";
import { installStoreUpdateChecks } from "./features/app-store/storeUpdate";
import { markLaunchSettled } from "./lib/launchSettled";
import { perfProbe } from "./features/development/perf-probe-hooks";

import "../global.css";

if (process.env.EXPO_PUBLIC_SHOWCASE === "1") {
  prepareNativeShowcaseCapture();
}

void hydrateWorkspaceSelections();

const linkingConfig = {
  initialRouteName: "Home",
  screens: createPathConfigForStaticNavigation(RootStack, { initialRouteName: "Home" }) ?? {},
} as const;

function getAppStateFromPath(path: string, options: Parameters<typeof getStateFromPath>[1]) {
  return Function.pipe(
    getStateFromPath(path, options),
    (state) => restoreDraftLinkState(state, path),
    (state) => restoreSettingsLinkState(state, settingsLinkPage()),
    takeThreadPromptLink,
    takeNewTaskPromptLink,
    withoutPairingTarget,
    startDevAutoConnect,
    takeScheduledTaskNewLink,
  );
}

const appLinking = {
  prefixes: [
    Linking.createURL("/"),
    "t3code://",
    "t3code-dev://",
    "t3code-preview://",
    "t3code-convene://",
    DEFAULT_HOSTED_APP_URL,
  ],
  config: { initialRouteName: "Home" },
  filter: (url: string) => shouldHandleAppLink(url, hasCloudPublicConfig(), isConveneMobileBuild),
  ...(Platform.OS === "android" && {
    subscribe(listener: (url: string) => void) {
      const subscription = Linking.addEventListener("url", ({ url }) => {
        if (rootNavigationRef.isReady()) takeCachedAndroidNotificationPath(Linking, url);
        listener(url);
      });
      return () => subscription.remove();
    },
  }),
  getInitialURL: async () => {
    const initial = await consumeInitialAppURL({
      getInitialURL: () => Linking.getInitialURL(),
      clearInitialURL: () => Linking.clearInitialURL(),
      consumeNativeLaunchIntent: () => consumeAndroidLaunchIntent("url"),
      cloudConfigured: hasCloudPublicConfig(),
      isAndroid: Platform.OS === "android",
    });
    if (initial && isConveneMobileBuild) {
      const resumed = await resumeConveneAuthLink(initial);
      if (resumed) return resumed.path;
    }
    return initial ?? (await launchWorkspaceURL());
  },
  getActionFromState: (
    state: Parameters<typeof getActionFromState>[0],
    options: Parameters<typeof getActionFromState>[1],
  ): ReturnType<typeof getActionFromState> => {
    const current = rootNavigationRef.isReady() ? rootNavigationRef.getRootState() : undefined;
    const selection = workspaceDetailLinkAction(state);
    // A link to a chat is a choice of that chat, also when the app had reopened that same chat.
    if (selection?.payload.detail.name === "Thread") markWorkspaceThreadReopened(undefined);
    return (
      // Our router handles the selection; React Navigation's type only lists its own actions.
      (selection as ReturnType<typeof getActionFromState>) ??
      pairingFormLinkAction(state, current) ??
      settingsLinkAction(state, current) ??
      getActionFromState(state, options)
    );
  },
  getStateFromPath: getAppStateFromPath,
};

function appLinkAction(href: string): NavigationAction {
  const state = getAppStateFromPath(href, linkingConfig);
  if (!state) throw new Error(`Failed to parse the href to a navigation state (${href}).`);
  return appLinking.getActionFromState(state, linkingConfig) ?? CommonActions.reset(state);
}

function linkToAppPath(href: string): void {
  linkToRootPath(href, appLinkAction);
}

const Navigation = createStaticNavigation(RootStack);

function handleNavigationStateChange(state: NavigationState | undefined): void {
  recordWorkspaceSelections(state);
  presentPendingIncomingShare();
  resolvePendingNewTaskPromptLink(state);
  resolvePendingThreadPromptLink(state);
  if (!state) return;
  // A launch that opens another route has no Home rows for the splash to wait for.
  if (state.routes[state.index]?.name !== "Home") settleLaunchSplashHomeRows();
  setAgentNotificationPathname(workspaceLocationFromState(state).pathname);
  recordAppShortcutNavigationState(state);
  pruneNewTaskFlowStates(state);
  pruneNewTaskBranchCheckouts(state);
  pruneIncomingShareImports(state);
}

function handleNavigationReady(): void {
  handleNavigationStateChange(rootNavigationRef.getRootState());
  flushRootNavigationQueue();
  if (Platform.OS === "android") {
    // Expo caches a tap even when the URL event arrives before navigation mounts.
    const path = takeCachedAndroidNotificationPath(Linking);
    if (path) linkToAppPath(path);
  }
}

declare const module: { readonly hot?: FoundationHotModule } | undefined;

/** Counts returns from the background, not Control Center or the app switcher. */
function installForegroundReturns(): () => void {
  let backgrounded = AppState.currentState === "background";
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "background") backgrounded = true;
    if (state !== "active" || !backgrounded) return;
    backgrounded = false;
    appAtomRegistry.update(foregroundReturnsAtom, (count) => count + 1);
  });
  return () => subscription.remove();
}

const aiSharingKey = "c3code.mobile-ai-sharing.v1";
const aiSharingDeviceOnly = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
let relaySharingAccount: string | null = null;
installMobileAiSharing({
  thread: (environmentId, threadId) =>
    appAtomRegistry.get(environmentThreadShells.quietThreadShellAtom({ environmentId, threadId })),
  config: (id) => appAtomRegistry.get(serverEnvironment.configValueAtom(id)),
  store: {
    identity: (id) => {
      const convene = isConveneMobileBuild ? readConveneSharingIdentity() : null;
      if (convene === undefined) return null;
      const prepared = appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(id));
      if (prepared._tag === "Some" && prepared.value.authenticatedDiscovery) return convene;
      const session = AsyncResult.getOrElse(
        appAtomRegistry.get(environmentSession.sessionStateAtom(id)),
        () => null,
      );
      return session?.authenticated && session.sessionId
        ? JSON.stringify([convene, relaySharingAccount, session.sessionId])
        : null;
    },
    read: () => SecureStore.getItemAsync(aiSharingKey, aiSharingDeviceOnly),
    write: (value) => SecureStore.setItemAsync(aiSharingKey, value, aiSharingDeviceOnly),
  },
  unavailable: () => void getMessages().then((m) => Alert.alert(m(SHARING_DENIED_MESSAGE))),
  confirm: async (copy) => {
    const m = await getMessages();
    const { title, message, confirmTitle } = copy(m);
    return new Promise((resolve) =>
      Alert.alert(
        title,
        message,
        [
          { text: m(msg("Cancel")), style: "cancel", onPress: () => resolve(false) },
          { text: confirmTitle, onPress: () => resolve(true) },
        ],
        { cancelable: true, onDismiss: () => resolve(false) },
      ),
    );
  },
});

const appServiceDisposers = [
  appAtomRegistry.subscribe(
    managedRelaySessionAtom,
    (session) => {
      const next = session?.accountId ?? null;
      if (relaySharingAccount !== null && relaySharingAccount !== next) {
        void revokeMobileAiSharing().catch(() => {});
      }
      relaySharingAccount = next;
    },
    { immediate: true },
  ),
  installUiRuntimeMemoryWarningGc(),
  installForegroundReturns(),
  subscribeComposerDraftModelReconciliation({
    registry: appAtomRegistry,
    threadShellAtom: environmentThreadShells.threadShellAtom,
    threadRefsAtom: environmentThreadShells.threadRefsAtom,
    shellStateAtom: environmentShell.stateAtom,
    pendingThreadIdsAtom: threadEnvironment.pendingThreadIdsAtom,
  }),
  subscribeMovedThreadDrafts({
    registry: appAtomRegistry,
    draftKeysAtom: unsentComposerDraftKeysAtom,
    threadShellAtom: environmentThreadShells.quietThreadShellAtom,
    threadRefsAtom: environmentThreadShells.threadRefsAtom,
    catalogValueAtom: environmentCatalog.catalogValueAtom,
    move: (from, to) => moveComposerDraftContent(scopedThreadKey(from), scopedThreadKey(to)),
  }),
  installAppearanceRuntime(),
  installAgentThreadRowLayout(),
  installSubscriptionUsageRefresh(),
  installPermissionUpdateNotice(),
  installThreadOutboxDelivery(),
  installIdleThreadPages(),
  installComposerAttachmentUploads(),
  startIncomingShareInbox(),
  installAgentNotificationNavigation(
    linkToAppPath,
    isConveneMobileBuild ? handleConvenePush : undefined,
  ),
  installAppShortcuts(linkToAppPath),
  installAppUpdateChecks(),
  ...(isConveneMobileBuild ? [] : [installStoreUpdateChecks()]),
  installShowcaseCapture(rootPathnameFromState),
];
disposeOnFoundationReplace(typeof module === "undefined" ? undefined : module.hot, () => {
  for (const dispose of appServiceDisposers) dispose();
});

// Cached shells are local reads that end in a fraction of this time; the limit keeps a failed
// read, or a list that does not lay out, from holding the splash screen.
const SPLASH_WAIT_MS = 1_500;
// Bundled images decode in a few frames; Welcome must open before the splash hold ends.
const WELCOME_PRELOAD_MS = 1_500;

function ConnectLaunch() {
  const { isLoaded, isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  const empty = useAtomValue(environmentCatalog.catalogValueAtom, (catalog) =>
    catalog.isReady ? catalog.entries.size === 0 : undefined,
  );
  const pending = !isSignedIn && (empty === undefined || (empty && !isLoaded));
  const decided = useRef(false);
  const { colorScheme } = useControlTheme();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Choose the first route once, even when account restoration outlasts the native splash.
  useLayoutEffect(() => {
    if (decided.current || pending) return;
    decided.current = true;
    if (!empty || isSignedIn) return;
    whenRootNavigationReady(() => {
      // A notification or link already chose its own destination.
      const routes = rootNavigationRef.getRootState()?.routes;
      if (routes?.length !== 1 || routes[0]?.name !== "Home") return;
      holdLaunchSplashForWelcome();
      // Welcome opens over the splash, so its first frame must already hold the decoded artwork.
      void Promise.race([
        preloadWelcomeArt(colorScheme).catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, WELCOME_PRELOAD_MS)),
      ]).then(() => {
        const current = rootNavigationRef.getRootState()?.routes;
        if (current?.length === 1 && current[0]?.name === "Home") {
          rootNavigationRef.navigate("Welcome");
        }
      });
    });
  }, [colorScheme, pending, empty, isSignedIn]);

  return <SplashScreenCoordinator welcomePending={pending} />;
}

function SplashScreenCoordinator({
  welcomePending = false,
}: {
  readonly welcomePending?: boolean;
}) {
  const { isReady } = useAppearancePreferences();
  const shellCachesRead = useAtomValue(shellCachesReadAtom);
  const homeRowsPending = useLaunchSplashHomeRowsPending();
  const [waitEnded, setWaitEnded] = useState(false);
  const welcomeHeld = useLaunchSplashWelcomeHeld();
  const hidden = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the limit on how long the native splash screen waits for cached shells and their rows
  useEffect(() => {
    const timer = setTimeout(() => setWaitEnded(true), SPLASH_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hides the native splash screen once preferences have loaded and the cached rows are laid out
  useEffect(() => {
    const canHide = splashCanHide({
      preferencesReady: isReady,
      shellCachesRead,
      // Home holds the splash in a layout effect of the commit that gives it rows. That can be
      // this commit, after this render read the store.
      homeRowsPending: homeRowsPending || launchSplashHomeRowsPending(),
      waitEnded,
    });
    if (!canHide || hidden.current || (welcomePending && !waitEnded)) return;
    // Launch chose Welcome in a layout effect of this commit; wait for it to draw frame 0.
    if (welcomeHeld || launchSplashWelcomeHeld()) return;
    hidden.current = true;
    settleLaunchSplashHomeRows();
    void SplashScreen.hide();
    markLaunchSplashHidden();
    // hide() lets Android draw. Give the first frame a chance to paint before other startup work.
    requestAnimationFrame(() => requestAnimationFrame(markLaunchSettled));
  }, [isReady, shellCachesRead, homeRowsPending, waitEnded, welcomeHeld, welcomePending]);

  return null;
}

function QuickActionsLanguage() {
  const locale = useLocale();
  const publishedLocale = useRef<string | undefined>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the launcher keeps quick action titles from the last publish, so a language switch republishes them
  useEffect(() => {
    if (Platform.OS !== "android" || publishedLocale.current === locale) return;
    publishedLocale.current = locale;
    republishAppShortcuts();
  }, [locale]);
  return null;
}

export default function App() {
  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <CloudAuthProvider>
        <AppearancePreferencesProvider>
          <I18nProvider>
            <AppContent />
          </I18nProvider>
        </AppearancePreferencesProvider>
      </CloudAuthProvider>
    </RegistryContext.Provider>
  );
}

function ConveneHomeArrival() {
  const { account, homeLanding } = useConveneAccount();
  const gt = useGT();
  const channel = gt`Convene notifications`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds the authorized device to native notification services
  useEffect(() => startConvenePush(channel, account?.identity), [channel, account?.identity]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens computer settings after a Home sign-in with no usable computer
  useEffect(() => {
    if (homeLanding !== "environments") return;
    whenRootNavigationReady(() => {
      if (takeConveneHomeLanding() && rootNavigationRef.getCurrentRoute()?.name === "Home") {
        openSettings(rootNavigationRef, "SettingsEnvironments");
      }
    });
  }, [homeLanding]);
  return null;
}

function AppContent() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes the Convene account on network and foreground changes
  useEffect(() => (isConveneMobileBuild ? startConveneAccount() : undefined), []);

  const { themeAppearance } = useAppearancePreferences();
  const navigationTheme = useMobileNavigationTheme();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- matches the Android navigation bar to the app theme, as StatusBar does for the status bar
  useEffect(() => {
    if (Platform.OS !== "android") return;
    void requireNativeModule<{ setNavigationBarStyle(light: boolean): Promise<void> }>(
      "T3NativeControls",
    ).setNavigationBarStyle(themeAppearance === "light");
  }, [themeAppearance]);

  return (
    <>
      {hasCloudPublicConfig() ? <ConnectLaunch /> : <SplashScreenCoordinator />}
      {isConveneMobileBuild ? <ConveneHomeArrival /> : null}
      <QuickActionsLanguage />
      <SubscriptionUsageCoordinator />
      {!isConveneMobileBuild ? <ConnectDeviceApprovalCoordinator /> : null}
      <GestureHandlerRootView
        className="flex-1"
        onTouchStartCapture={perfProbe?.touchStart}
        onTouchEndCapture={perfProbe?.touchEnd}
        onTouchCancelCapture={perfProbe?.touchEnd}
      >
        <KeyboardProvider statusBarTranslucent>
          <SafeAreaProvider>
            <StatusBar barStyle={themeAppearance === "dark" ? "light-content" : "dark-content"} />
            {/* native-stack needs the theme's dark flag to select dark native headers. */}
            <GlobalVoiceInputControl>
              <NativeLayoutMetricsProvider>
                <ConveneAndroidUpdateProvider>
                  <Navigation
                    ref={attachRootNavigation}
                    linking={appLinking}
                    onReady={handleNavigationReady}
                    theme={navigationTheme}
                    onStateChange={handleNavigationStateChange}
                  />
                </ConveneAndroidUpdateProvider>
                <Dialog.Host />
                <ThreadArrangementHost />
                <AccountSheetHost />
                <ProjectChipIconRasterizer />
              </NativeLayoutMetricsProvider>
            </GlobalVoiceInputControl>
            <OverlayPortalHost />
            {hasCloudPublicConfig() ? <WelcomeAfterSignOut /> : null}
          </SafeAreaProvider>
        </KeyboardProvider>
      </GestureHandlerRootView>
    </>
  );
}
