import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { RemoteOpenResolution } from "./remoteOpen";
import { resolveFileContextMenuAbsolutePath, useFileContextMenu } from "./fileContextMenu";

const state = vi.hoisted(() => ({
  config: {
    availableEditors: ["vscode", "file-manager"],
    shellRevealInFileManager: true,
    shellRevealInFileManagerKind: "files",
    environment: { platform: { os: "linux" } },
  },
  remoteOpen: { state: { mode: "local-exec" }, isResolved: true } as RemoteOpenResolution,
  preference: null as string | null,
  native: vi.fn(),
  browser: vi.fn(),
  toast: vi.fn(),
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: () => state.config,
}));
vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  return { ...gt, useMessages: () => gt.mSource };
});
vi.mock("./state/server", () => ({ serverEnvironment: { configValueAtom: (id: unknown) => id } }));
vi.mock("./state/shell", () => ({ shellEnvironment: { openInEditor: "openInEditor" } }));
vi.mock("./state/use-atom-command", () => ({ useAtomCommand: () => state.native }));
vi.mock("./state/session", () => ({
  readEnvironmentScope: () => true,
  useEnvironmentScope: () => true,
}));
vi.mock("./browserEditorAction", () => ({
  useBrowserEditorAction: () => ({ unavailableReason: null, open: state.browser }),
}));
vi.mock("./components/files/useFileCopy", () => ({ useFileCopy: () => null }));
vi.mock("./editorMenuIcons", () => ({
  useEditorMenuIcons: () => new Map([["vscode", "data:image/png,fixture"]]),
}));
vi.mock("./remoteOpen", () => ({
  useRemoteOpenState: () => state.remoteOpen.state,
  useRemoteOpenResolution: () => state.remoteOpen,
  useRemoteCapableEditors: () => [],
}));
vi.mock("./hooks/useLocalStorage", () => ({
  getLocalStorageItem: () => state.preference,
  useLocalStorage: () => [
    state.preference,
    (editor: string) => {
      state.preference = editor;
    },
  ],
}));
vi.mock("./i18n", () => ({
  i18n: { t: (key: string) => key },
  useTranslate: () => (key: string) => key,
}));
vi.mock("./components/ui/toast", () => ({ toastManager: { add: state.toast } }));

const BASE_TARGET = {
  environmentId: EnvironmentId.make("environment-local"),
  filePath: "src/index.ts",
  workspaceRoot: "/workspace/project",
};

describe("resolveFileContextMenuAbsolutePath", () => {
  it("strips the repository prefix when the repo root is nested in the workspace", () => {
    expect(
      resolveFileContextMenuAbsolutePath({
        ...BASE_TARGET,
        workspaceRoot: "/workspace/project/packages/app",
        repositoryRoot: "/workspace/project",
        filePath: "packages/app/src/index.ts",
      }),
    ).toBe("/workspace/project/packages/app/src/index.ts");
  });

  it("returns null for paths outside the workspace when a repository root is set", () => {
    expect(
      resolveFileContextMenuAbsolutePath({
        ...BASE_TARGET,
        workspaceRoot: "/workspace/project/packages/app",
        repositoryRoot: "/workspace/project",
        filePath: "other/src/index.ts",
      }),
    ).toBeNull();
  });

  it("rejects absolute paths without a workspace root, matching diff path resolution", () => {
    expect(
      resolveFileContextMenuAbsolutePath({
        ...BASE_TARGET,
        workspaceRoot: undefined,
        filePath: "/absolute/src/index.ts",
      }),
    ).toBeNull();
  });
});

beforeEach(() => {
  state.preference = null;
  state.remoteOpen = { state: { mode: "local-exec" }, isResolved: true };
  state.native.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.browser.mockReset().mockResolvedValue(undefined);
  state.toast.mockReset();
});

it("uses browser by default, remembers explicit editors and keeps system open and reveal separate", async () => {
  const menu = useFileContextMenu(BASE_TARGET.environmentId, {
    projectId: ProjectId.make("project"),
    workspacePath: BASE_TARGET.workspaceRoot,
  });
  const items = menu.buildItems(BASE_TARGET);
  expect(items.map((item) => item.id)).toEqual([
    "open-editor",
    "open",
    "reveal-in-folder",
    "open-with",
  ]);
  expect(items.find((item) => item.id === "open-with")?.children).toEqual([
    expect.objectContaining({ id: "editor:browser" }),
    expect.objectContaining({ id: "editor:vscode", iconImage: "data:image/png,fixture" }),
  ]);
  await menu.activate("open-editor", { ...BASE_TARGET, filePath: "src/index.ts:10:3" });
  expect(state.browser).toHaveBeenCalledExactlyOnceWith(
    "/workspace/project/src/index.ts:10:3",
    true,
  );
  expect(state.preference).toBeNull();

  await menu.activate("editor:vscode", BASE_TARGET);
  expect(state.preference).toBe("vscode");
  state.native.mockClear();
  await menu.activate("open-editor", BASE_TARGET);
  expect(state.native).toHaveBeenCalledExactlyOnceWith({
    environmentId: BASE_TARGET.environmentId,
    input: {
      cwd: "/workspace/project/src/index.ts",
      editor: "vscode",
      projectRoot: "/workspace/project",
    },
  });

  await menu.activate("open", BASE_TARGET);
  await menu.activate("reveal-in-folder", BASE_TARGET);
  expect(state.native).toHaveBeenLastCalledWith({
    environmentId: BASE_TARGET.environmentId,
    input: {
      cwd: "/workspace/project/src/index.ts",
      editor: "file-manager",
      position: {},
      reveal: true,
    },
  });
  expect(state.preference).toBe("vscode");
});

it("does not act on another environment's target or a path outside the executing workspace", async () => {
  const menu = useFileContextMenu(BASE_TARGET.environmentId, {
    projectId: ProjectId.make("project"),
    workspacePath: BASE_TARGET.workspaceRoot,
  });
  await menu.activate("open-editor", {
    ...BASE_TARGET,
    environmentId: EnvironmentId.make("other"),
  });
  await menu.activate("open-editor", {
    ...BASE_TARGET,
    repositoryRoot: "/workspace",
    filePath: "elsewhere/index.ts",
  });
  expect(state.native).not.toHaveBeenCalled();
  expect(state.browser).not.toHaveBeenCalled();
});

it.each<[string, RemoteOpenResolution]>([
  ["remote unavailable", { state: { mode: "remote-unavailable" }, isResolved: true }],
  ["unresolved", { state: { mode: "local-exec" }, isResolved: false }],
])("offers and executes no host file action when remote open is %s", async (_mode, resolution) => {
  state.remoteOpen = resolution;
  const menu = useFileContextMenu(BASE_TARGET.environmentId);
  expect(menu.buildItems(BASE_TARGET)).toEqual([]);
  await menu.activate("open", BASE_TARGET);
  await menu.activate("reveal-in-folder", BASE_TARGET);
  expect(state.native).not.toHaveBeenCalled();
});
