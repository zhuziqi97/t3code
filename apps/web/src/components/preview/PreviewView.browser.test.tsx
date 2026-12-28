import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  BUILT_IN_BROWSER_PROFILES,
  DEFAULT_BROWSER_PROFILE_ID,
} from "@t3tools/contracts/browserProfile";
import {
  DEFAULT_PREVIEW_APPEARANCE,
  DEFAULT_PREVIEW_ZOOM_FACTOR,
  FILL_PREVIEW_VIEWPORT,
} from "@t3tools/contracts/preview";
import { type ComponentProps } from "react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import type { Project } from "~/types";

import type { PreviewableServer } from "./useDiscoveredLocalServers";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(async (_tabId: string, _url: string): Promise<void> => undefined),
  rememberPreviewUrl: vi.fn(),
  readPreparedConnection: vi.fn(() => ({ httpBaseUrl: "http://172.25.85.75:3773" })),
  readEnvironmentScope: vi.fn((_environmentId?: unknown, _scope?: unknown) => true),
  setAnnotationSendEnabled: vi.fn(async (_tabId: string, _enabled: boolean): Promise<void> => {}),
  cancelPickElement: vi.fn(async (_tabId: string) => undefined),
  openPictureInPicture: vi.fn(async (_tabId: string): Promise<void> => undefined),
  closePictureInPicture: vi.fn(async (_tabId: string): Promise<void> => undefined),
  pickElement: vi.fn(),
  addPreviewAnnotation: vi.fn(),
  addImage: vi.fn(),
  pictureInPicture: false,
  showEmptyState: false,
  idleServerTab: false,
  idleDesktopTab: false,
  idleDesktopOverlay: false,
  loading: false,
  nativeServerTab: false,
  streamedServerTab: false,
  serverEpoch: null as string | null,
  servers: [] as PreviewableServer[],
  shellProjectId: null as string | null,
  projects: [] as Project[],
  recordingTabIds: new Set<string>(),
  recordingRuntimeTabId: null as string | null,
  recordVisitForThread: vi.fn(),
  captureScreenshot: vi.fn(),
  stopBrowserRecording: vi.fn(),
  readArtifact: vi.fn(async (_path: string) => new Uint8Array([1, 2, 3])),
}));

const STUB_BROWSER_DEFAULTS = {
  viewport: FILL_PREVIEW_VIEWPORT,
  zoomFactor: DEFAULT_PREVIEW_ZOOM_FACTOR,
  appearance: DEFAULT_PREVIEW_APPEARANCE,
  autoShowFloatingPreview: true,
  profiles: BUILT_IN_BROWSER_PROFILES,
  profileId: DEFAULT_BROWSER_PROFILE_ID,
};

// The desktop bridge only exists inside Electron; the view reads it once at import.
vi.mock(import("./previewBridge"), async (original) => ({
  ...(await original()),
  previewBridge: {
    navigate: mocks.navigate,
    pickElement: mocks.pickElement,
    captureScreenshot: mocks.captureScreenshot,
    readArtifact: mocks.readArtifact,
    revealArtifact: vi.fn(async () => undefined),
    annotationVoice: { onEvent: () => () => {}, update: async () => {} },
    setAnnotationSendEnabled: mocks.setAnnotationSendEnabled,
    cancelPickElement: mocks.cancelPickElement,
    refresh: vi.fn(async () => undefined),
    goBack: vi.fn(async () => undefined),
    goForward: vi.fn(async () => undefined),
    hardReload: vi.fn(async () => undefined),
    openDevTools: vi.fn(async () => undefined),
    setColorScheme: vi.fn(async () => undefined),
    zoomIn: vi.fn(async () => undefined),
    zoomOut: vi.fn(async () => undefined),
    resetZoom: vi.fn(async () => undefined),
    clearCookies: vi.fn(async () => undefined),
    clearCache: vi.fn(async () => undefined),
    pictureInPicture: {
      open: mocks.openPictureInPicture,
      close: mocks.closePictureInPicture,
    },
    findInPage: vi.fn(async () => undefined),
    stopFindInPage: vi.fn(async () => undefined),
    onFindResult: vi.fn(() => () => undefined),
  } as never,
}));
vi.mock(import("~/browserHistoryStore"), async (original) => ({
  ...(await original()),
  recordVisitForThread: mocks.recordVisitForThread,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  readPreparedConnection: mocks.readPreparedConnection as never,
  readEnvironmentScope: mocks.readEnvironmentScope,
  useEnvironmentScope: mocks.readEnvironmentScope,
}));
vi.mock(import("~/browser/browserDefaults"), async (original) => ({
  ...(await original()),
  useBrowserDefaults: () => STUB_BROWSER_DEFAULTS,
  getBrowserDefaults: () => STUB_BROWSER_DEFAULTS,
}));
vi.mock(import("~/previewStateStore"), async (original) => ({
  ...(await original()),
  rememberPreviewUrl: mocks.rememberPreviewUrl,
  useThreadPreviewState: (() => ({
    activeTabId: "tab-1",
    endedServerTabs: {},
    serverEpoch: mocks.serverEpoch,
    desktopByTabId: {
      "tab-1": {
        hasWebContents: true,
        navStatus: mocks.idleDesktopOverlay
          ? { _tag: "Idle" }
          : { _tag: "Success", url: "http://example.com/", title: "Example" },
        canGoBack: false,
        canGoForward: false,
        loading: mocks.loading,
        zoomFactor: 1,
        pictureInPicture: mocks.pictureInPicture,
        colorScheme: "system",
        audioMuted: false,
        audible: false,
        controller: "none",
      },
    },
    recentlySeenUrls: [],
    sessions: mocks.showEmptyState
      ? {}
      : mocks.idleServerTab || mocks.idleDesktopTab
        ? {
            "tab-1": {
              threadId: "thread-1",
              tabId: "tab-1",
              runtime: mocks.idleDesktopTab ? "desktop" : "server",
              navStatus: { _tag: "Idle" },
              canGoBack: false,
              canGoForward: false,
              updatedAt: "2026-07-13T00:00:00.000Z",
            },
          }
        : {
            "tab-1": {
              threadId: "thread-1",
              tabId: "tab-1",
              runtime: mocks.nativeServerTab || mocks.streamedServerTab ? "server" : "desktop",
              navStatus: { _tag: "Success", url: "http://example.com/", title: "Example" },
              canGoBack: false,
              canGoForward: false,
              updatedAt: "2026-07-13T00:00:00.000Z",
            },
          },
  })) as never,
}));
vi.mock(import("~/connection/catalog"), async (original) => {
  const { BearerConnectionTarget } = await import("@t3tools/client-runtime/connection");
  const Option = await import("effect/Option");
  const { Atom } = await import("effect/reactivity");
  const environmentId = EnvironmentId.make("environment-1");
  const target = new BearerConnectionTarget({ environmentId, label: "WSL", connectionId: "wsl" });
  const actual = await original();
  const catalogValueAtom = Atom.make({
    isReady: true,
    entries: new Map([[environmentId, { target, profile: Option.none() }]]),
  });
  return {
    ...actual,
    environmentCatalog: {
      ...actual.environmentCatalog,
      catalogValueAtom: catalogValueAtom as never,
    },
  };
});
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentHttpBaseUrl: () => "http://172.25.85.75:3773",
  usePrimaryEnvironmentId: () => null,
  readPrimaryEnvironmentId: () => null,
}));
vi.mock(import("~/hooks/useSettings"), async (original) => {
  const { DEFAULT_CLIENT_SETTINGS } = await import("@t3tools/contracts/settings");
  return {
    ...(await original()),
    getClientSettings: () => DEFAULT_CLIENT_SETTINGS,
    useClientSettings: ((select?: (settings: typeof DEFAULT_CLIENT_SETTINGS) => unknown) =>
      select
        ? select(DEFAULT_CLIENT_SETTINGS)
        : DEFAULT_CLIENT_SETTINGS) as typeof import("~/hooks/useSettings").useClientSettings,
    isClientSettingsHydrated: () => true,
  };
});
vi.mock(import("~/browser/browserRecording"), async (original) => ({
  ...(await original()),
  findActiveBrowserRecordingRuntimeTabId: () => mocks.recordingRuntimeTabId,
  useActiveBrowserRecordingTabIds: () => mocks.recordingTabIds,
  stopBrowserRecording: mocks.stopBrowserRecording,
}));
vi.mock(import("./useDiscoveredLocalServers"), async (original) => ({
  ...(await original()),
  useDiscoveredLocalServers: () => mocks.servers,
}));
vi.mock(import("./usePreviewSession"), async (original) => ({
  ...(await original()),
  usePreviewSession: () => {},
}));

// Capture toasts belong to the capture's thread and only render while it is open.
vi.mock(import("~/hooks/useThreadRouteTarget"), async (original) => ({
  ...(await original()),
  useThreadRouteTarget: () => ({
    kind: "server" as const,
    threadRef: { environmentId: "environment-1", threadId: "thread-1" } as never,
  }),
}));

vi.mock(import("~/browser/previewRuntime"), async (original) => ({
  ...(await original()),
  useRendersServerTabNatively: () => mocks.nativeServerTab,
}));

vi.mock(import("~/browser/browserViewportActions"), { spy: true });
// The real surface opens a preview stream to the server; only its box matters here.
vi.mock(import("~/browser/ServerBrowserSurface"), async (original) => ({
  ...(await original()),
  ServerBrowserSurface: ((props: { className?: string }) => (
    <div data-testid="server-browser-surface" className={props.className} />
  )) as never,
}));

import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { useBrowserPointerStore } from "~/browser/browserPointerStore";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { usePreviewMiniPlayerStore } from "~/previewMiniPlayerStore";
import { PreviewView } from "./PreviewView";
import { ToastProvider } from "~/components/ui/toast";
import { ComposerHandleContext } from "~/composerHandleContext";
import type { ChatComposerHandle } from "../chat/ChatComposer";

const TEST_THREAD_REF = {
  environmentId: EnvironmentId.make("environment-1"),
  threadId: ThreadId.make("thread-1"),
} as const;
const TEST_RUNTIME_TAB_ID = previewRuntimeTabId(TEST_THREAD_REF, null, "tab-1");

function view(onSendAnnotation?: ComponentProps<typeof PreviewView>["onSendAnnotation"]) {
  return (
    <PreviewView
      threadRef={TEST_THREAD_REF}
      tabId="tab-1"
      visible
      {...(onSendAnnotation ? { onSendAnnotation } : {})}
    />
  );
}

function project(environmentId: string, projectId: string): Project {
  return {
    environmentId: EnvironmentId.make(environmentId),
    id: ProjectId.make(projectId),
    title: projectId,
    workspaceRoot: `/workspace/${projectId}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-07-13T00:00:00.000Z",
    updatedAt: "2026-07-13T00:00:00.000Z",
  };
}

// The mocked modules and stores are shared by the whole file, so every test starts by
// resetting them.
function setup() {
  vi.clearAllMocks();
  mocks.readEnvironmentScope.mockReset().mockReturnValue(true);
  mocks.setAnnotationSendEnabled.mockReset().mockResolvedValue(undefined);
  mocks.pickElement.mockReset();
  mocks.pictureInPicture = false;
  mocks.showEmptyState = false;
  mocks.idleServerTab = false;
  mocks.idleDesktopTab = false;
  mocks.idleDesktopOverlay = false;
  mocks.loading = false;
  mocks.nativeServerTab = false;
  mocks.streamedServerTab = false;
  mocks.serverEpoch = null;
  mocks.servers = [];
  mocks.shellProjectId = null;
  mocks.projects = [];
  mocks.recordingTabIds = new Set();
  mocks.recordingRuntimeTabId = null;
  useComposerDraftStore.setState({
    addPreviewAnnotation: mocks.addPreviewAnnotation,
    addImage: mocks.addImage,
    draftThreadsByThreadKey: {},
    logicalProjectDraftThreadKeyByLogicalProjectKey: {},
    draftsByThreadKey: {},
  });
  usePreviewMiniPlayerStore.setState({ byThreadKey: {} });
  useBrowserPointerStore.setState({ byTabId: {} });
}

describe("PreviewView", () => {
  const savedCapture = (kind: "screenshot" | "recording", sizeBytes = 3) => {
    const artifact =
      kind === "screenshot"
        ? { id: "shot", path: "/artifacts/shot.png", mimeType: "image/png", sizeBytes }
        : { id: "clip", path: "/artifacts/clip.webm", mimeType: "video/webm", sizeBytes };
    if (kind === "recording") {
      mocks.recordingRuntimeTabId = TEST_RUNTIME_TAB_ID;
      mocks.stopBrowserRecording.mockResolvedValue(artifact);
    } else {
      mocks.captureScreenshot.mockResolvedValue(artifact);
    }
    return artifact;
  };

  const renderWithComposer = (handle: Partial<ChatComposerHandle>) =>
    render(
      <ComposerHandleContext value={{ current: handle as ChatComposerHandle }}>
        <ToastProvider timeout={0}>{view()}</ToastProvider>
      </ComposerHandleContext>,
    );

  it.each([
    { kind: "screenshot", capture: "Capture screenshot", saved: "Screenshot saved" },
  ] as const)("stages a saved $kind in its chat from Attach to chat", async (capture) => {
    setup();
    const artifact = savedCapture(capture.kind);
    const attachFilesToThread = vi.fn(async (_threadRef: unknown, _files: File[]) => true);
    const attachmentLimitFor = vi.fn(() => ({ maxBytes: 1024, indirectRoute: null }));
    await using _screen = await renderWithComposer({ attachFilesToThread, attachmentLimitFor });
    await userEvent.click(page.getByRole("button", { name: capture.capture }));
    await expect.element(page.getByText(capture.saved)).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Copy path" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Copy image" })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Attach to chat" }));

    await vi.waitFor(() => expect(attachFilesToThread).toHaveBeenCalledOnce());
    expect(attachmentLimitFor).toHaveBeenCalledWith(TEST_THREAD_REF, {
      name: artifact.path.slice(11),
      type: artifact.mimeType,
    });
    expect(mocks.readArtifact).toHaveBeenCalledWith(artifact.id, 1024);
    const [threadRef, [file]] = attachFilesToThread.mock.calls[0]!;
    expect(threadRef).toBe(TEST_THREAD_REF);
    expect(file).toMatchObject({ name: artifact.path.slice(11), type: artifact.mimeType, size: 3 });

    attachmentLimitFor.mockReturnValue(null as never);
    await userEvent.click(page.getByRole("button", { name: "Attach to chat" }));
    await expect
      .element(page.getByText("Open the chat this capture came from and try again."))
      .toBeVisible();
    expect(mocks.readArtifact).toHaveBeenCalledOnce();
  });

  it("disables Float preview over chat on an idle server tab until a page loads", async () => {
    setup();
    mocks.idleServerTab = true;
    await using screen = await render(view());
    await expect
      .element(page.getByRole("button", { name: "Float preview over chat" }))
      .toBeDisabled();

    mocks.idleServerTab = false;
    mocks.streamedServerTab = true;
    await screen.rerender(view());
    await expect
      .element(page.getByRole("button", { name: "Float preview over chat" }))
      .toBeEnabled();
  });
});

vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  readThreadShell: (() =>
    mocks.shellProjectId ? { projectId: ProjectId.make(mocks.shellProjectId) } : null) as never,
  useQuietThreadShell: (() =>
    mocks.shellProjectId ? { projectId: ProjectId.make(mocks.shellProjectId) } : null) as never,
  readProject: (ref) =>
    mocks.projects.find(
      (candidate) =>
        candidate.environmentId === ref.environmentId && candidate.id === ref.projectId,
    ) ?? null,
  readProjects: () => mocks.projects,
  useProjects: () => mocks.projects,
}));
describe("PreviewView navigation", () => {
  it("publishes pending visits on the next navigation after project hydration and keeps separate environment histories", async () => {
    setup();

    const history =
      await vi.importActual<typeof import("~/browserHistoryStore")>("~/browserHistoryStore");
    history.resetBrowserHistoryForTests();
    await using root = await render(null, { router: false });
    const secondThread = { ...TEST_THREAD_REF, threadId: ThreadId.make("second-thread") };
    const remoteThread = {
      ...secondThread,
      environmentId: EnvironmentId.make("other-environment"),
    };
    try {
      history.recordVisitForThread(TEST_THREAD_REF, "http://localhost:3000/one", 123);
      await act(() =>
        root.rerender(<PreviewView threadRef={TEST_THREAD_REF} tabId="tab-1" visible />),
      );
      expect(history.useBrowserHistoryStore.getState().byProjectKey).toEqual({});
      mocks.shellProjectId = "project-a";
      mocks.projects = [
        project("environment-1", "project-a"),
        project("other-environment", "project-a"),
      ];
      await act(() =>
        root.rerender(<PreviewView threadRef={TEST_THREAD_REF} tabId="tab-1" visible />),
      );
      await act(() =>
        history.recordVisitForThread(TEST_THREAD_REF, "http://localhost:3000/hydrated", 124),
      );
      await vi.waitFor(() =>
        expect(
          history.useBrowserHistoryStore.getState().byProjectKey[
            "environment-1:/workspace/project-a"
          ],
        ).toEqual([
          { url: "http://localhost:3000/hydrated", lastVisitedAt: 124 },
          { url: "http://localhost:3000/one", lastVisitedAt: 123 },
        ]),
      );
      await act(() =>
        root.rerender(<PreviewView threadRef={secondThread} tabId="tab-1" visible />),
      );
      await act(() => history.recordVisitForThread(secondThread, "http://localhost:3000/two", 125));
      await vi.waitFor(() =>
        expect(
          history.useBrowserHistoryStore
            .getState()
            .byProjectKey["environment-1:/workspace/project-a"]?.map((entry) => entry.url),
        ).toEqual([
          "http://localhost:3000/two",
          "http://localhost:3000/hydrated",
          "http://localhost:3000/one",
        ]),
      );
      await act(() =>
        root.rerender(<PreviewView threadRef={remoteThread} tabId="tab-1" visible />),
      );
      await act(() =>
        history.recordVisitForThread(remoteThread, "http://localhost:3000/remote", 126),
      );
      await vi.waitFor(() =>
        expect(
          history.useBrowserHistoryStore.getState().byProjectKey[
            "other-environment:/workspace/project-a"
          ],
        ).toEqual([{ url: "http://localhost:3000/remote", lastVisitedAt: 126 }]),
      );
      expect(
        history.useBrowserHistoryStore.getState().byProjectKey[
          "environment-1:/workspace/project-a"
        ],
      ).toHaveLength(3);
      expect(history.useBrowserHistoryStore.getState().pendingVisitsByThreadKey).toEqual({});
    } finally {
      await act(() => root.unmount());
      history.resetBrowserHistoryForTests();
      vi.unstubAllGlobals();
    }
  });

  it("records history for a draft thread before its server shell exists", async () => {
    setup();

    const history =
      await vi.importActual<typeof import("~/browserHistoryStore")>("~/browserHistoryStore");
    history.resetBrowserHistoryForTests();
    mocks.projects = [project("environment-1", "draft-project")];
    useComposerDraftStore
      .getState()
      .setLogicalProjectDraftThreadId(
        "environment-1:/workspace/draft-project",
        scopeProjectRef(TEST_THREAD_REF.environmentId, ProjectId.make("draft-project")),
        DraftId.make("draft-1"),
        { threadId: TEST_THREAD_REF.threadId },
      );
    await using root = await render(null, { router: false });
    try {
      await act(() =>
        root.rerender(<PreviewView threadRef={TEST_THREAD_REF} tabId="tab-1" visible />),
      );
      await act(() =>
        history.recordVisitForThread(TEST_THREAD_REF, "http://localhost:3000/draft", 126),
      );
      await vi.waitFor(() =>
        expect(
          history.useBrowserHistoryStore.getState().byProjectKey[
            "environment-1:/workspace/draft-project"
          ],
        ).toEqual([{ url: "http://localhost:3000/draft", lastVisitedAt: 126 }]),
      );
    } finally {
      await act(() => root.unmount());
      history.resetBrowserHistoryForTests();
      vi.unstubAllGlobals();
    }
  });
});
