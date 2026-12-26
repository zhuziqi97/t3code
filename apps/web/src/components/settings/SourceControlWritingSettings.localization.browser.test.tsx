import "~/index.css";
import { act, render as renderTestUi, type Screen } from "../../../test/render";
import { type ReactNode } from "react";

import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type UnifiedSettings } from "@t3tools/contracts/settings";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";

const state = vi.hoisted(() => ({
  settings: [] as UnifiedSettings[],
  update: vi.fn(),
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));
vi.mock("./useScopedSettings", async (original) => ({
  ...(await original<typeof import("./useScopedSettings")>()),
  useScopedSettings: () => state.settings[0],
  useScopedSettingsMixed: (keys: (keyof UnifiedSettings)[]) =>
    keys.some((key) =>
      state.settings.some((settings) => settings[key] !== state.settings[0]![key]),
    ),
  useUpdateScopedSettings: () => state.update,
}));
vi.mock("./SettingsScopeContext", async (original) => ({
  ...(await original<typeof import("./SettingsScopeContext")>()),
  useSettingsScope: () => ({
    environment: null,
    connectedEnvironments: [],
    targets: state.settings.map((settings, index) => ({
      environmentId: EnvironmentId.make(`controlled-host-${index}`),
      projectId: null,
      settings,
    })),
  }),
}));
vi.mock("./useScopedModelAvailability", async (original) => ({
  ...(await original<typeof import("./useScopedModelAvailability")>()),
  useScopedModelDisabledReason: () => () => null,
}));
vi.mock("../../state/server", async (original) => ({
  ...(await original<typeof import("../../state/server")>()),
  EMPTY_SERVER_PROVIDERS: [],
}));
vi.mock("../chat/ProviderModelPicker", async (original) => ({
  ...(await original<typeof import("../chat/ProviderModelPicker")>()),
  ProviderModelPicker: () => null,
}));
vi.mock("./settingsLayout", async (original) => ({
  ...(await original<typeof import("./settingsLayout")>()),
  SETTINGS_PICKER_TRIGGER_CLASSNAME: "",
  SettingsRow: ({
    title,
    description,
    control,
    resetAction,
    children,
  }: {
    title: ReactNode;
    description: ReactNode;
    control: ReactNode;
    resetAction: ReactNode;
    children: ReactNode;
  }) => (
    <section>
      {title}
      {description}
      {control}
      {resetAction}
      {children}
    </section>
  ),
  SettingsSection: ({ title, children }: { title: ReactNode; children: ReactNode }) => (
    <section>
      {title}
      {children}
    </section>
  ),
  SettingResetButton: ({ label, onClick }: { label: string; onClick: () => void }) => (
    <button onClick={onClick}>{label}</button>
  ),
}));

import { changeLanguage } from "../../i18n";
import { BranchNamingSettings } from "./BranchNamingSettings";
import { SourceControlWritingSettingsSection } from "./SourceControlWritingSettings";
import { ThreadTitleInstructionsSettings } from "./ThreadTitleInstructionsSettings";

let root: Screen;
let container: HTMLDivElement;

const render = async () =>
  await act(async () => root.rerender(<SourceControlWritingSettingsSection />));
const switchLanguage = async () => await act(async () => changeLanguage("zh"));
const type = async (input: HTMLInputElement | HTMLTextAreaElement, value: string) =>
  await act(async () => {
    input.focus();
    const prototype =
      input instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const button = (label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent?.trim() === label,
  )!;
async function choose(label: string, optionLabel: string) {
  await act(async () =>
    container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click(),
  );
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (node) => node.textContent?.trim() === optionLabel,
  )!;
  await act(async () => option.click());
}

it("keeps custom writing drafts through a language switch and saves native writing modes", async () => {
  await using _lifecycle = await setupLifecycle();

  await render();
  await type(
    container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Custom commit and pull request instructions"]',
    )!,
    "  Preserve MY-PROJECT and issue #42.  ",
  );
  await switchLanguage();
  const input = container.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="自定义提交与 pull request 指令"]',
  )!;
  expect(input.value).toBe("  Preserve MY-PROJECT and issue #42.  ");
  expect(state.update).not.toHaveBeenCalled();
  await act(async () => input.blur());
  expect(state.update).toHaveBeenCalledExactlyOnceWith({
    sourceControlWritingStyle: { customInstructions: "Preserve MY-PROJECT and issue #42." },
  });
  await choose("提交与 PR 文案", "约定式提交");
  expect(state.update).toHaveBeenLastCalledWith({
    sourceControlWritingStyle: {
      mode: "conventional_commits",
      customInstructions: "Preserve MY-PROJECT and issue #42.",
    },
  });
  expect(state.update).toHaveBeenCalledTimes(2);
});

it("preserves a branch prefix draft and writes the original prefix on blur", async () => {
  await using _lifecycle = await setupLifecycle();

  await act(() => root.rerender(<BranchNamingSettings />));
  await type(
    container.querySelector<HTMLInputElement>('input[aria-label="Branch prefix"]')!,
    "alice/",
  );
  await switchLanguage();
  const input = container.querySelector<HTMLInputElement>('input[aria-label="分支前缀"]')!;
  expect(input.value).toBe("alice/");
  expect(state.update).not.toHaveBeenCalled();
  await act(async () => input.blur());
  expect(state.update).toHaveBeenCalledExactlyOnceWith({ branchNamePrefix: "alice/" });
});

it("preserves custom branch instructions and uses the native semantic mode from a Chinese choice", async () => {
  await using _lifecycle = await setupLifecycle();

  state.settings[0] = { ...state.settings[0]!, branchNamingMode: "custom" };
  await act(() => root.rerender(<BranchNamingSettings />));
  await type(
    container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Branch naming instructions"]',
    )!,
    "Keep TEAM-42 in the branch name.",
  );
  await switchLanguage();
  const input = container.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="分支命名指令"]',
  )!;
  expect(input.value).toBe("Keep TEAM-42 in the branch name.");
  expect(state.update).not.toHaveBeenCalled();
  await act(async () => input.blur());
  expect(state.update).toHaveBeenCalledExactlyOnceWith({
    branchNameInstructions: "Keep TEAM-42 in the branch name.",
  });
  await choose("工作树分支命名", "语义前缀");
  expect(state.update).toHaveBeenLastCalledWith({ branchNamingMode: "semantic" });
  expect(state.update).toHaveBeenCalledTimes(2);
});

it("keeps an edited bulk draft without applying it until the translated action is chosen", async () => {
  await using _lifecycle = await setupLifecycle();

  state.settings.push({
    ...state.settings[0]!,
    sourceControlWritingStyle: {
      ...state.settings[0]!.sourceControlWritingStyle,
      customInstructions: "Other environment instructions",
    },
  });
  await render();
  await act(async () => button("Write custom instructions for all").click());
  expect(button("Apply instructions to all").disabled).toBe(true);
  await type(
    container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Custom commit and pull request instructions for all selected environments"]',
    )!,
    "  Keep the raw Project-X naming.  ",
  );
  await switchLanguage();
  expect(
    container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="所有所选环境共用的自定义提交与 pull request 指令"]',
    )!.value,
  ).toBe("  Keep the raw Project-X naming.  ");
  expect(state.update).not.toHaveBeenCalled();
  await act(async () => button("将指令应用到全部环境").click());
  expect(state.update).toHaveBeenCalledExactlyOnceWith({
    sourceControlWritingStyle: {
      mode: "custom",
      customInstructions: "Keep the raw Project-X naming.",
    },
  });
});

it.each([false, true])(
  "keeps title instructions, focus and selection across language changes with mixed targets %s",
  async (mixedTargets) => {
    await using _lifecycle = await setupLifecycle();
    state.settings[0] = {
      ...state.settings[0]!,
      threadTitleInstructions: "Keep Project-X and PR #42 unchanged.",
    };
    if (mixedTargets) {
      state.settings.push({
        ...state.settings[0],
        threadTitleInstructions: "Other host instructions",
      });
    }
    await act(() => root.rerender(<ThreadTitleInstructionsSettings />));
    const input = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Thread title instructions"]',
    )!;
    expect(input.value).toBe(mixedTargets ? "" : "Keep Project-X and PR #42 unchanged.");
    await type(input, "  Keep USER-TEXT, /tmp/Project-X and PR #42.  ");
    input.setSelectionRange(7, 16);

    await switchLanguage();
    expect(container.querySelector('[aria-label="会话标题生成说明"]')).toBe(input);
    expect(input.value).toBe("  Keep USER-TEXT, /tmp/Project-X and PR #42.  ");
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([7, 16]);
    expect(state.update).not.toHaveBeenCalled();

    await act(() => input.blur());
    expect(state.update).toHaveBeenCalledExactlyOnceWith({
      threadTitleInstructions: "Keep USER-TEXT, /tmp/Project-X and PR #42.",
    });
  },
);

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
  state.settings = [
    {
      ...DEFAULT_UNIFIED_SETTINGS,
      branchNamingMode: "static",
      branchNamePrefix: "my/",
      sourceControlWritingStyle: {
        ...DEFAULT_UNIFIED_SETTINGS.sourceControlWritingStyle,
        mode: "custom",
        customInstructions: "Original instructions",
      },
    },
  ];
  state.update.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = renderStack.use(await renderTestUi(null, { container: container, router: false }));

  renderStack = stack.move();
  return renderStack;
}
