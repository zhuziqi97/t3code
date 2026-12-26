import { page } from "vite-plus/test/browser";
import "~/index.css";
import { act, render as renderTestUi, type Screen } from "../../../test/render";
import { type ReactNode } from "react";

import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type UnifiedSettings } from "@t3tools/contracts/settings";
import { resolveWorktreeCleanup } from "@t3tools/shared/projectSettings";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";

const state = vi.hoisted(() => ({
  settings: null as UnifiedSettings | null,
  project: false,
  update: vi.fn(),
  clear: vi.fn(),
}));
vi.mock("./useScopedSettings", async (original) => ({
  ...(await original<typeof import("./useScopedSettings")>()),
  useScopedSettings: () => state.settings,
  useScopedSettingsMixed: () => false,
  useUpdateScopedSettings: () => state.update,
  useClearScopedSettings: () => state.clear,
}));
vi.mock("./SettingsScopeContext", async (original) => ({
  ...(await original<typeof import("./SettingsScopeContext")>()),
  useSettingsScope: () => {
    const target = {
      environmentId: EnvironmentId.make("controlled-host"),
      settings: state.settings,
      sources: { worktreeCleanup: state.project ? "project" : "environment" },
    };
    return {
      scope: { kind: state.project ? "project" : "environment" },
      target,
      targets: [target],
      connectedEnvironments: [
        {
          environmentId: target.environmentId,
          serverConfig: {
            environment: {
              capabilities: {
                worktreesDirectory: true,
                projectWorktreeCleanup: true,
                storageCleanup: true,
              },
            },
          },
        },
      ],
    };
  },
}));
vi.mock("./settingsLayout", async (original) => ({
  ...(await original<typeof import("./settingsLayout")>()),
  SettingsRow: ({
    title,
    description,
    control,
    resetAction,
  }: {
    title: ReactNode;
    description: ReactNode;
    control: ReactNode;
    resetAction: ReactNode;
  }) => (
    <section>
      {title}
      {description}
      {control}
      {resetAction}
    </section>
  ),
  SettingsSection: ({ title, children }: { title: ReactNode; children: ReactNode }) => (
    <section>
      {title}
      {children}
    </section>
  ),
  SettingsPageContainer: ({ children }: { children: ReactNode }) => <main>{children}</main>,
  SettingResetButton: ({ label, onClick }: { label: string; onClick: () => void }) => (
    <button onClick={onClick}>{label}</button>
  ),
}));

import { changeLanguage } from "../../i18n";
import {
  WorktreesDirectoryRow,
  WorktreeCleanupSection,
  StorageCleanupSections,
} from "./StorageSettings";
function StorageSettingsPanel() {
  return (
    <>
      <WorktreesDirectoryRow />
      <WorktreeCleanupSection />
      <StorageCleanupSections />
    </>
  );
}

let root: Screen;
let container: HTMLDivElement;

const render = async () => await act(async () => root.rerender(<StorageSettingsPanel />));
const switchLanguage = async (language: "en" | "zh") =>
  await act(async () => changeLanguage(language));
const type = async (input: HTMLInputElement, value: string) =>
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

it("preserves an uncommitted worktree directory while labels switch and writes the original path on blur", async () => {
  await using _lifecycle = await setupLifecycle();

  await render();
  await type(
    container.querySelector<HTMLInputElement>('input[aria-label="Worktree location"]')!,
    "/raw/path with spaces/worktrees",
  );
  await switchLanguage("zh");
  const input = container.querySelector<HTMLInputElement>('input[aria-label="工作树位置"]')!;
  expect(input.value).toBe("/raw/path with spaces/worktrees");
  expect(state.update).not.toHaveBeenCalled();
  await act(async () => input.blur());
  expect(state.update).toHaveBeenCalledExactlyOnceWith({
    worktreesDirectory: "/raw/path with spaces/worktrees",
  });
});

it("preserves a retention draft and submits days under the original cleanup key", async () => {
  await using _lifecycle = await setupLifecycle();

  await render();
  await page.getByRole("textbox", { name: "Delete old rotated logs in days" }).fill("21");
  await switchLanguage("zh");
  const input = container.querySelector<HTMLInputElement>(
    'input[aria-label="删除旧轮转日志（天）"]',
  )!;
  expect(input.value).toBe("21");
  expect(state.update).not.toHaveBeenCalled();
  await act(async () => input.blur());
  expect(state.update).toHaveBeenCalledExactlyOnceWith(
    { storageCleanup: { logsAfterDays: 21 } },
    { onFailed: expect.any(Function) },
  );
});

it("uses translated project modes without translating their stored values or inheritance keys", async () => {
  await using _lifecycle = await setupLifecycle();

  state.project = true;
  state.settings = {
    ...state.settings!,
    worktreeCleanup: { mode: "custom", rules: resolveWorktreeCleanup(state.settings!, null) },
  };
  await render();
  await switchLanguage("zh");
  const trigger = container.querySelector<HTMLButtonElement>(
    'button[aria-label="自动清理工作树"]',
  )!;
  await act(async () => trigger.click());
  const choice = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (node) => node.textContent?.trim() === "关闭",
  )!;
  await act(async () => choice.click());
  expect(state.update).toHaveBeenCalledExactlyOnceWith({ worktreeCleanup: { mode: "off" } });
  expect(state.clear).not.toHaveBeenCalled();
  await act(async () => trigger.click());
  const inherit = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (node) => node.textContent?.trim() === "继承",
  )!;
  await act(async () => inherit.click());
  expect(state.clear).toHaveBeenCalledExactlyOnceWith(["worktreeCleanup"]);
});

let renderStack: AsyncDisposableStack;
async function setupLifecycle() {
  await using stack = new AsyncDisposableStack();
  renderStack = stack;
  stack.defer(async () => {
    await act(async () => root.unmount());
    container.remove();
    await changeLanguage("en");
    vi.unstubAllGlobals();
  });

  await changeLanguage("en");
  state.project = false;
  state.settings = {
    ...DEFAULT_UNIFIED_SETTINGS,
    worktreesDirectory: "/original/path",
    storageCleanup: { ...DEFAULT_UNIFIED_SETTINGS.storageCleanup, logsAfterDays: 14 },
  };
  state.update.mockReset();
  state.clear.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = renderStack.use(await renderTestUi(null, { container: container, router: false }));

  renderStack = stack.move();
  return renderStack;
}
