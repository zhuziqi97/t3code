import { describe, expect, it, vi } from "vite-plus/test";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import {
  addPreparingComposerImages,
  cancelPreparingComposerImages,
} from "../components/chat/preparingComposerImages";
import { readPendingWorkspaceDefault } from "../lib/draftWorkspaceDefaults";
import { resolveDefaultProjectRef, useNewThreadHandler } from "./useHandleNewThread";
import { handleDesktopAppActivationRequest } from "../desktopAppActivation";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";

const testState = vi.hoisted(() => {
  let completeNavigation: () => void = () => undefined;
  let navigationLoad = Promise.resolve();
  let markNavigationStarted: () => void = () => undefined;
  let navigationStarted = Promise.resolve();
  let projectRemoved = false;
  type ProjectFile = { readonly defaultThreadEnvMode?: "local" | "worktree" } | null;
  let completeProjectFileRead: (value: ProjectFile) => void = () => undefined;
  let projectFileRead = Promise.resolve<ProjectFile>(null);
  let connectedEnvironmentIds = ["environment-primary", "environment-ssh"];
  let targetSettings = {
    defaultThreadEnvMode: "local" as "local" | "worktree" | null,
    newWorktreesStartFromOrigin: false,
    defaultModelSelection: null,
    defaultRuntimeMode: "full-access" as RuntimeMode,
  };
  let storedDraft: {
    readonly draftId: string;
    readonly environmentId: string;
    readonly promotedTo: null;
    readonly threadId: string;
    readonly projectId?: string;
    readonly envMode?: "local" | "worktree";
    readonly worktreePath?: string | null;
    readonly branch?: string | null;
    readonly workspaceExplicit?: boolean;
  } | null = null;
  let openDraftRoute: { readonly kind: "draft"; readonly draftId: string } | null = null;
  let draftsWithUserText = new Set<string>();
  let openDraftGroup: { readonly id: string; readonly name: string } | undefined;
  let draftHasExplicitModelPick = false;
  const router = {
    latestLoadPromise: undefined as Promise<void> | undefined,
    state: {
      location: { href: "/", pathname: "/" },
      matches: [{ params: {} as { draftId?: string } }],
    },
    navigate: vi.fn((request: { readonly params: { readonly draftId: string } }) => {
      router.state.location.href = `/draft/${request.params.draftId}`;
      router.state.location.pathname = router.state.location.href;
      router.latestLoadPromise = navigationLoad.then(() => {
        router.state.matches = [{ params: request.params }];
      });
      markNavigationStarted();
      return router.latestLoadPromise;
    }),
    buildLocation: (request: { readonly params: { readonly draftId: string } }) => ({
      pathname: `/draft/${request.params.draftId}`,
    }),
  };
  const draftStore = {
    getComposerDraft: vi.fn((draftId: string) => ({ draftId })),
    getDraftSessionByLogicalProjectKey: vi.fn(() => storedDraft),
    getDraftSession: vi.fn((draftId: string) =>
      storedDraft?.draftId === draftId
        ? { envMode: "local", startFromOrigin: false, worktreePath: null, ...storedDraft }
        : openDraftRoute?.draftId === draftId
          ? {
              draftId,
              logicalProjectKey: "remote-project",
              promotedTo: null,
              threadId: "thread-open",
              group: openDraftGroup,
              createdAt: "2026-01-01T00:00:00.000Z",
              runtimeMode: "full-access",
              interactionMode: "default",
            }
          : null,
    ),
    getDraftThread: vi.fn(() => null),
    applyStickyState: vi.fn(),
    setDraftThreadContext: vi.fn(
      (draftId: string, context: Partial<NonNullable<typeof storedDraft>>) => {
        if (storedDraft?.draftId === draftId) storedDraft = { ...storedDraft, ...context };
      },
    ),
    setLogicalProjectDraftThreadId: vi.fn(
      (
        _logicalProjectKey: string,
        projectRef: { environmentId: string; projectId: string },
        draftId: string,
        options: Pick<
          NonNullable<typeof storedDraft>,
          "threadId" | "envMode" | "workspaceExplicit"
        > & { readonly group?: NonNullable<typeof openDraftGroup> },
      ) => {
        storedDraft = { ...projectRef, ...options, draftId, promotedTo: null };
      },
    ),
    setModelSelection: vi.fn(),
    setPrompt: vi.fn(),
  };

  return {
    deferNavigation() {
      navigationLoad = new Promise<void>((resolve) => {
        completeNavigation = resolve;
      });
    },
    get navigationStarted() {
      return navigationStarted;
    },
    completeNavigation: () => completeNavigation(),
    completeProjectFileRead: (value: ProjectFile) => completeProjectFileRead(value),
    switchMachine() {
      if (storedDraft !== null)
        storedDraft = { ...storedDraft, environmentId: "environment-primary" };
    },
    draftStore,
    get projectFileRead() {
      return projectFileRead;
    },
    get projectRemoved() {
      return projectRemoved;
    },
    get connectedEnvironmentIds() {
      return connectedEnvironmentIds;
    },
    disconnect(environmentId: string) {
      connectedEnvironmentIds = connectedEnvironmentIds.filter((id) => id !== environmentId);
    },
    removeProject() {
      projectRemoved = true;
    },
    hasUserText: (draft: { readonly draftId?: string } | null | undefined) =>
      draft?.draftId !== undefined && draftsWithUserText.has(draft.draftId),
    giveUserText(draftId: string) {
      draftsWithUserText = new Set([...draftsWithUserText, draftId]);
    },
    get draftHasExplicitModelPick() {
      return draftHasExplicitModelPick;
    },
    pickModelInDraft() {
      draftHasExplicitModelPick = true;
    },
    get openDraftRoute() {
      return openDraftRoute;
    },
    registerDraft(draft: NonNullable<typeof storedDraft>) {
      storedDraft = draft;
    },
    openEmptyDraft(draftId: string, group?: typeof openDraftGroup) {
      openDraftRoute = { kind: "draft", draftId };
      router.state.location = { href: `/draft/${draftId}`, pathname: `/draft/${draftId}` };
      openDraftGroup = group;
    },
    get targetSettings() {
      return targetSettings;
    },
    reset(
      nextStoredDraft: typeof storedDraft,
      workspaceDefaults = {
        envMode: "local" as "local" | "worktree" | null,
        startFromOrigin: false,
      },
    ) {
      storedDraft = nextStoredDraft ? { projectId: "project-remote", ...nextStoredDraft } : null;
      openDraftRoute = null;
      draftsWithUserText = new Set();
      projectRemoved = false;
      openDraftGroup = undefined;
      draftHasExplicitModelPick = false;
      connectedEnvironmentIds = ["environment-primary", "environment-ssh"];
      targetSettings = {
        defaultThreadEnvMode: workspaceDefaults.envMode,
        newWorktreesStartFromOrigin: workspaceDefaults.startFromOrigin,
        defaultModelSelection: null,
        defaultRuntimeMode: "full-access",
      };
      router.state.location.href = "/";
      router.state.location.pathname = "/";
      router.state.matches = [{ params: {} }];
      router.latestLoadPromise = undefined;
      navigationLoad = Promise.resolve();
      navigationStarted = new Promise<void>((resolve) => {
        markNavigationStarted = resolve;
      });
      router.navigate.mockClear();
      draftStore.setDraftThreadContext.mockClear();
      draftStore.setLogicalProjectDraftThreadId.mockClear();
      draftStore.setPrompt.mockClear();
      draftStore.applyStickyState.mockClear();
      draftStore.setModelSelection.mockClear();
      projectFileRead = new Promise<ProjectFile>((resolve) => {
        completeProjectFileRead = resolve;
      });
    },
    router,
  };
});

const testServerConfigs = () =>
  new Map([
    [
      "environment-primary",
      {
        settings: {
          ...testState.targetSettings,
          newWorktreesStartFromOrigin: !testState.targetSettings.newWorktreesStartFromOrigin,
        },
      },
    ],
    ["environment-ssh", { settings: testState.targetSettings }],
  ]);

vi.mock("../rpc/atomRegistry", () => ({
  appAtomRegistry: {
    get: (atom: unknown) =>
      atom === "connected-environment-ids"
        ? testState.connectedEnvironmentIds
        : testServerConfigs(),
  },
}));

vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown) =>
    atom === "primary-settings"
      ? { newWorktreesStartFromOrigin: !testState.targetSettings.newWorktreesStartFromOrigin }
      : testServerConfigs(),
}));
vi.mock("@t3tools/client-runtime/environment", () => ({
  scopedProjectKey: (ref: { environmentId: string; projectId: string }) =>
    `${ref.environmentId}:${ref.projectId}`,
  scopeProjectRef: (environmentId: string, projectId: string) => ({ environmentId, projectId }),
  scopeThreadRef: (environmentId: string, threadId: string) => ({ environmentId, threadId }),
}));
vi.mock("@t3tools/shared/projectSettings", () => ({
  resolveProjectSettings: (
    settings: Record<string, unknown>,
    _projectId: unknown,
    _project: unknown,
    projectFile?: { defaultThreadEnvMode?: "local" | "worktree" } | null,
  ) => ({
    settings:
      projectFile === undefined
        ? settings
        : {
            ...settings,
            defaultThreadEnvMode:
              settings.defaultThreadEnvMode ?? projectFile?.defaultThreadEnvMode ?? "local",
          },
    sources: { defaultModelSelection: "environment", defaultThreadEnvMode: "environment" },
    overrides: {},
  }),
  resolveNewThreadEnvMode: (input: {
    projectSettings: { settings: { defaultThreadEnvMode: "local" | "worktree" } };
  }) => input.projectSettings.settings.defaultThreadEnvMode,
}));
vi.mock("@tanstack/react-router", () => ({
  useParams: () => null,
  useRouter: () => testState.router,
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useCallback: <T>(callback: T) => callback,
  useMemo: <T>(factory: () => T) => factory(),
}));
vi.mock("../components/ui/toast", () => ({ toastManager: { add: vi.fn() } }));
vi.mock("../components/Sidebar.logic", () => ({
  orderItemsByPreferredIds: ({ items }: { items: unknown[] }) => items,
}));
vi.mock("../composerDraftStore", () => {
  const useComposerDraftStore = Object.assign(() => null, {
    getState: () => testState.draftStore,
  });
  return {
    composerDraftHasUserContent: (draft: { readonly draftId?: string } | null | undefined) =>
      testState.hasUserText(draft),
    markPromotedDraftThreadByRef: vi.fn(),
    useComposerDraftStore,
  };
});
vi.mock("../lib/chatThreadActions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/chatThreadActions")>()),
  hasExplicitComposerModelSelection: () => testState.draftHasExplicitModelPick,
  resolveNewThreadModelSelectionOverride: () => ({ instanceId: "codex", model: "project-model" }),
}));
vi.mock("../providerInstances", () => ({
  resolveProjectDefaultProviderModelSelection: () => null,
}));
vi.mock("../lib/t3ProjectFileDefaults", () => ({
  peekT3ProjectFile: () => undefined,
  readT3ProjectFile: () => testState.projectFileRead,
}));
vi.mock("../lib/utils", () => ({
  newDraftId: () => "draft-delayed",
  newThreadId: () => "thread-delayed",
}));
vi.mock("@t3tools/client-runtime/state/project-grouping", () => ({
  deriveLogicalProjectKeyFromSettings: () => "remote-project",
  getProjectOrderKey: () => "remote-project",
  selectProjectGroupingSettings: () => ({}),
}));
vi.mock("../state/entities", () => {
  const project = {
    id: "project-remote",
    environmentId: "environment-ssh",
    workspaceRoot: "/remote/project",
    defaultThreadEnvMode: null,
    defaultModelSelection: null,
  };
  return {
    readProject: () => (testState.projectRemoved ? null : project),
    readProjects: () => (testState.projectRemoved ? [] : [project]),
    readThreadShell: () => null,
    readThreadShells: () => [],
    useProjects: () => [],
    useThread: () => null,
  };
});
vi.mock("../state/projects", () => ({ defaultProjectFallbackReadyAtom: () => true }));
vi.mock("../state/olderSettledShelf", () => ({ readUnloadedThreadCount: () => 0 }));
vi.mock("../state/presentation", () => ({
  environmentSummaries: { connectedEnvironmentIdsAtom: "connected-environment-ids" },
}));
vi.mock("../state/server", () => ({
  environmentServerConfigsAtom: {},
  primaryServerSettingsAtom: "primary-settings",
}));
vi.mock("../threadRoutes", () => ({
  resolveThreadRouteTarget: (params: { draftId?: string }) =>
    testState.openDraftRoute ??
    (params.draftId ? { kind: "draft", draftId: params.draftId } : null),
}));
vi.mock("../uiStateStore", () => ({
  legacyProjectCwdPreferenceKey: () => "remote-project",
  useUiStateStore: () => [],
}));
vi.mock("./useSettings", () => ({ getClientSettings: () => ({}) }));

describe.each([
  ["new", null],
  [
    "reusable",
    {
      draftId: "draft-existing",
      environmentId: "environment-ssh",
      promotedTo: null,
      threadId: "thread-existing",
    },
  ],
])("useNewThreadHandler with a %s draft", (_, draft) => {
  it("acknowledges the draft opened concurrently by the landing page", async () => {
    testState.reset(draft);
    testState.targetSettings.defaultThreadEnvMode = null;
    testState.deferNavigation();
    const projectRef = {
      environmentId: "environment-ssh",
      projectId: "project-remote",
    } as ScopedProjectRef;
    const openThread = useNewThreadHandler();
    const landingOpen = openThread(projectRef, { replace: true });
    const activation = handleDesktopAppActivationRequest(
      {
        version: 1,
        requestId: "cli-first-project",
        type: "open-workspace",
        workspaceRoot: "/remote/project",
        platform: "linux",
      },
      {
        getTarget: () => ({ environmentId: projectRef.environmentId, platform: "linux" }),
        findProject: () => ({
          ...projectRef,
          id: projectRef.projectId,
          workspaceRoot: "/remote/project",
        }),
        createProject: vi.fn(async () => projectRef.projectId),
        waitForProject: vi.fn(async () => undefined),
        openThread,
      },
    );

    testState.completeProjectFileRead(null);
    await testState.navigationStarted;
    expect(testState.router.state.location.href).toMatch(/^\/draft\//);
    expect(testState.router.state.matches[0]!.params).toEqual({});
    testState.completeNavigation();
    const opened = await landingOpen;

    await expect(activation).resolves.toMatchObject({
      ok: true,
      projectId: "project-remote",
      threadId: opened!.threadId,
    });
    expect(testState.router.navigate).toHaveBeenCalledTimes(1);
    expect(testState.draftStore.setLogicalProjectDraftThreadId).toHaveBeenCalledTimes(1);
  });

  it.each(["approval-required", "auto-accept-edits", "auto", "full-access"] as const)(
    "uses the target environment's %s permissions for new threads",
    async (runtimeMode) => {
      testState.reset(draft);
      testState.targetSettings.defaultRuntimeMode = runtimeMode;
      const projectRef = {
        environmentId: "environment-ssh",
        projectId: "project-remote",
      } as never;
      const pendingOpen = useNewThreadHandler()(projectRef);
      testState.completeProjectFileRead(null);
      const opened = await pendingOpen;

      expect(testState.draftStore.setLogicalProjectDraftThreadId).toHaveBeenCalledWith(
        "remote-project",
        projectRef,
        opened!.draftId,
        expect.objectContaining({ runtimeMode }),
      );
    },
  );

  it("does not return to the already opened draft after the user navigates elsewhere", async () => {
    testState.reset(draft);
    testState.targetSettings.defaultThreadEnvMode = null;
    const openThread = useNewThreadHandler();
    const pendingOpen = openThread(
      { environmentId: "environment-ssh", projectId: "project-remote" } as never,
      { replace: true },
    );

    await testState.navigationStarted;
    testState.router.state.location = { href: "/usage", pathname: "/usage" };
    testState.completeProjectFileRead({ defaultThreadEnvMode: "worktree" });
    await expect(pendingOpen).resolves.toBeNull();

    expect(testState.router.state.location.href).toBe("/usage");
    expect(testState.router.navigate).toHaveBeenCalledOnce();
    expect(testState.draftStore.setLogicalProjectDraftThreadId).toHaveBeenCalledOnce();
  });

  it.each(["navigate away", "remove project"])(
    "does not acknowledge a concurrent open after %s while its route loads",
    async (action) => {
      testState.reset(draft);
      testState.targetSettings.defaultThreadEnvMode = null;
      testState.deferNavigation();
      const projectRef = {
        environmentId: "environment-ssh",
        projectId: "project-remote",
      } as ScopedProjectRef;
      const openThread = useNewThreadHandler();
      const landingOpen = openThread(projectRef, { replace: true });
      const concurrentOpen = openThread(projectRef);
      testState.completeProjectFileRead(null);
      await testState.navigationStarted;
      if (action === "navigate away") {
        testState.router.state.location = { href: "/usage", pathname: "/usage" };
      } else {
        testState.removeProject();
      }
      testState.completeNavigation();

      await landingOpen;
      await expect(concurrentOpen).resolves.toBeNull();
      expect(testState.router.navigate).toHaveBeenCalledTimes(1);
      expect(testState.draftStore.setLogicalProjectDraftThreadId).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ["environment-ssh", "another-project"],
    ["another-environment", "project-remote"],
  ])("does not acknowledge a draft opened in %s / %s", async (environmentId, projectId) => {
    testState.reset(draft);
    testState.targetSettings.defaultThreadEnvMode = null;
    const pendingOpen = useNewThreadHandler()({
      environmentId: "environment-ssh",
      projectId: "project-remote",
    } as never);
    testState.draftStore.setLogicalProjectDraftThreadId(
      "remote-project",
      { environmentId, projectId },
      "draft-other",
      { threadId: "thread-other" },
    );
    void testState.router.navigate({ params: { draftId: "draft-other" } });
    testState.router.navigate.mockClear();
    testState.draftStore.setLogicalProjectDraftThreadId.mockClear();
    testState.completeProjectFileRead(null);

    await expect(pendingOpen).resolves.toBeNull();
    expect(testState.router.state.location.href).toBe("/draft/draft-other");
    expect(testState.router.navigate).not.toHaveBeenCalled();
    expect(testState.draftStore.setLogicalProjectDraftThreadId).not.toHaveBeenCalled();
  });

  it("reuses the draft another opener has started navigating to", async () => {
    testState.reset(draft);
    testState.deferNavigation();
    testState.registerDraft({
      draftId: "draft-home",
      environmentId: "environment-ssh",
      projectId: "project-remote",
      promotedTo: null,
      threadId: "thread-home",
    });
    void testState.router.navigate({ params: { draftId: "draft-home" } });
    const pendingOpen = useNewThreadHandler()(
      { environmentId: "environment-ssh", projectId: "project-remote" } as never,
      { replace: true },
    );
    testState.completeNavigation();

    await expect(pendingOpen).resolves.toEqual({
      draftId: "draft-home",
      threadId: "thread-home",
    });
    expect(testState.router.navigate).toHaveBeenCalledOnce();
    expect(testState.draftStore.setLogicalProjectDraftThreadId).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "applies the delayed workspace default only without a manual choice (%s)",
    async (manual) => {
      testState.reset(draft, { envMode: null, startFromOrigin: true });
      const opened = await useNewThreadHandler()({
        environmentId: "environment-ssh",
        projectId: "project-remote",
      } as ScopedProjectRef);
      expect(opened).not.toBeNull();
      const id = opened!.draftId;
      const pendingDefault = readPendingWorkspaceDefault(id);
      expect(pendingDefault).not.toBeNull();

      testState.giveUserText(id);
      if (manual)
        testState.draftStore.setDraftThreadContext(id, {
          envMode: "local",
          workspaceExplicit: true,
        });
      testState.draftStore.setDraftThreadContext.mockClear();
      testState.completeProjectFileRead({ defaultThreadEnvMode: "worktree" });
      await pendingDefault;

      if (manual) {
        expect(testState.draftStore.setDraftThreadContext).not.toHaveBeenCalled();
      } else {
        expect(testState.draftStore.setDraftThreadContext).toHaveBeenCalledWith(id, {
          envMode: "worktree",
          startFromOrigin: true,
        });
      }
      expect(testState.draftStore.setPrompt).not.toHaveBeenCalled();
      expect(testState.router.navigate).toHaveBeenCalledOnce();
    },
  );

  it("ignores the original project's workspace default after the draft moves machines", async () => {
    testState.reset(draft, { envMode: null, startFromOrigin: false });
    const opened = await useNewThreadHandler()({
      environmentId: "environment-ssh",
      projectId: "project-remote",
    } as never);
    testState.draftStore.setDraftThreadContext.mockClear();
    const pendingDefault = readPendingWorkspaceDefault(opened!.draftId);
    expect(pendingDefault).not.toBeNull();

    testState.switchMachine();
    expect(readPendingWorkspaceDefault(opened!.draftId)).toBeNull();
    testState.completeProjectFileRead({ defaultThreadEnvMode: "worktree" });
    await pendingDefault;

    expect(testState.draftStore.setDraftThreadContext).not.toHaveBeenCalled();
  });

  it("sets the prompt before the draft shows", async () => {
    testState.reset(draft);
    const pendingOpen = useNewThreadHandler()(
      { environmentId: "environment-ssh", projectId: "project-remote" } as never,
      { prompt: "Read the playbook. " },
    );

    testState.completeProjectFileRead(null);
    const opened = await pendingOpen;

    expect(testState.draftStore.setPrompt).toHaveBeenCalledWith(
      opened?.draftId,
      "Read the playbook. ",
    );
    expect(testState.draftStore.setPrompt.mock.invocationCallOrder[0]).toBeLessThan(
      testState.router.navigate.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("ignores the delayed workspace default once the project is removed", async () => {
    testState.reset(draft);
    testState.targetSettings.defaultThreadEnvMode = null;
    const pendingOpen = useNewThreadHandler()(
      { environmentId: "environment-ssh", projectId: "project-remote" } as never,
      { replace: true },
    );

    testState.removeProject();
    testState.draftStore.setDraftThreadContext.mockClear();
    testState.completeProjectFileRead({ defaultThreadEnvMode: "worktree" });

    await expect(pendingOpen).resolves.toBeNull();
    expect(testState.router.navigate).toHaveBeenCalledOnce();
    expect(testState.draftStore.setDraftThreadContext).not.toHaveBeenCalled();
  });
});

it("rejects a missing project before creating a draft or looking up execution defaults", async () => {
  testState.reset(null);
  const openThread = useNewThreadHandler();
  await expect(
    openThread({ environmentId: "environment-ssh", projectId: "project-deleted" } as never),
  ).rejects.toThrow("This project is no longer available");
  expect(testState.draftStore.setLogicalProjectDraftThreadId).not.toHaveBeenCalled();
});

describe("useNewThreadHandler", () => {
  it("keeps existing text when another action supplies a prompt during navigation", async () => {
    testState.reset(null);
    testState.deferNavigation();
    const projectRef = {
      environmentId: "environment-ssh",
      projectId: "project-remote",
    } as ScopedProjectRef;
    const open = useNewThreadHandler();
    const first = open(projectRef);
    await testState.navigationStarted;
    testState.giveUserText("draft-delayed");
    const second = open(projectRef, { prompt: "Read the playbook. " });
    testState.completeNavigation();

    await expect(second).resolves.toEqual(await first);
    expect(testState.draftStore.setPrompt).not.toHaveBeenCalled();
    expect(testState.router.navigate).toHaveBeenCalledOnce();
  });

  it("leaves a draft with a preparing screenshot on its original machine", async () => {
    const draftId = "draft-image";
    testState.reset({
      draftId,
      environmentId: "environment-primary",
      promotedTo: null,
      threadId: "thread-image",
    });
    const file = new File(["image"], "screenshot.png", { type: "image/png" });
    addPreparingComposerImages(draftId, [{ id: "image", name: file.name, file, hidden: false }]);
    try {
      const opened = await useNewThreadHandler()(
        { environmentId: "environment-ssh", projectId: "project-remote" } as never,
        { prompt: "Review this issue" },
      );
      expect(opened?.draftId).toBe("draft-delayed");
      expect(testState.draftStore.setPrompt).toHaveBeenCalledExactlyOnceWith(
        "draft-delayed",
        "Review this issue",
      );
    } finally {
      cancelPreparingComposerImages(draftId);
    }
  });

  it("seeds the prompt into the empty draft that is already open", async () => {
    testState.reset(null);
    testState.openEmptyDraft("draft-open");

    const opened = await useNewThreadHandler()(
      { environmentId: "environment-ssh", projectId: "project-remote" } as never,
      { prompt: "Read the playbook. " },
    );

    expect(opened?.draftId).toBe("draft-open");
    expect(testState.draftStore.setPrompt).toHaveBeenCalledWith(
      "draft-open",
      "Read the playbook. ",
    );
  });
});

describe("useNewThreadHandler with a thread group", () => {
  const projectRef = { environmentId: "environment-ssh", projectId: "project-remote" } as never;
  const group = { id: "group-1", name: "Launch" };

  it.each([
    // An ordinary New thread never takes over the group's open draft, nor the reverse.
    { name: "an ordinary thread from a group draft", open: group, ask: undefined, reuses: false },
    { name: "a group thread from an ordinary draft", open: undefined, ask: group, reuses: false },
    {
      name: "a group thread from another group's draft",
      open: { ...group, id: "group-2" },
      ask: group,
      reuses: false,
    },
    { name: "a group thread from that group's draft", open: group, ask: group, reuses: true },
  ])("$name reuses the open empty draft: $reuses", async ({ open, ask, reuses }) => {
    testState.reset(null);
    testState.openEmptyDraft("draft-open", open);

    const opened = await useNewThreadHandler()(projectRef, ask ? { group: ask } : undefined);

    expect(opened?.draftId).toBe(reuses ? "draft-open" : "draft-delayed");
    expect(testState.draftStore.getDraftSessionByLogicalProjectKey).toHaveBeenLastCalledWith(
      "remote-project",
      ask?.id,
    );
    const written = testState.draftStore.setLogicalProjectDraftThreadId.mock.lastCall?.[3];
    expect(written?.group).toEqual(reuses ? undefined : ask);
  });
});

describe("default project selection", () => {
  it("prefers the last used project in its environment and falls back when unavailable", () => {
    const projects = [
      { id: "project", environmentId: "first", workspaceRoot: "/first" },
      { id: "project", environmentId: "last-used", workspaceRoot: "/last-used" },
    ].map((project) => ({
      ...project,
      id: project.id as ProjectId,
      environmentId: project.environmentId as EnvironmentId,
      title: project.environmentId,
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-11-09T00:00:00.000Z",
      updatedAt: "2026-11-09T00:00:00.000Z",
    }));
    expect(resolveDefaultProjectRef(projects, [], "last-used:project")).toEqual({
      environmentId: "last-used",
      projectId: "project",
    });
    expect(
      resolveDefaultProjectRef(projects.slice(0, 1), [], "last-used:project", false),
    ).toBeNull();
    expect(resolveDefaultProjectRef(projects.slice(0, 1), [], "last-used:project")).toEqual({
      environmentId: "first",
      projectId: "project",
    });
    expect(
      resolveDefaultProjectRef(
        [projects[0]!, { ...projects[1]!, archivedAt: "2026-11-09T00:00:00.000Z" }],
        [],
        "last-used:project",
      ),
    ).toEqual({ environmentId: "first", projectId: "project" });
  });
});
