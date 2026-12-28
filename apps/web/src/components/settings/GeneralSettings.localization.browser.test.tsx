import "~/index.css";
import { act, render as renderTestUi, type Screen } from "../../../test/render";
import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";

import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  settings: null as UnifiedSettings | null,
  update: vi.fn(),
  confirm: vi.fn(),
}));
vi.mock("../../env", async (original) => ({
  ...(await original<typeof import("../../env")>()),
  isElectron: true,
}));
vi.mock("../../localApi", async (original) => ({
  ...(await original<typeof import("../../localApi")>()),
  ensureLocalApi: () => ({ dialogs: { confirm: state.confirm } }),
}));
vi.mock("./useScopedSettings", async (original) => ({
  ...(await original<typeof import("./useScopedSettings")>()),
  useScopedSettings: (selector?: (settings: UnifiedSettings) => unknown) =>
    selector ? selector(state.settings!) : state.settings,
  useUpdateScopedSettings: () => state.update,
  useScopedSettingsMixed: () => false,
  useScopedSettingSource: () => "environment",
  useScopedSettingsWriteAllowed: () => true,
  useClearScopedSettings: () => vi.fn(),
  useClearProjectOverrides: () => vi.fn(),
}));
vi.mock("./SettingsScopeContext", async (original) => ({
  ...(await original<typeof import("./SettingsScopeContext")>()),
  useSettingsScope: () => ({
    scope: { kind: "all", environmentIds: [] },
    environment: null,
    connectedEnvironments: [],
    targets: [],
    target: null,
    groups: [],
    search: {},
    selectScope: vi.fn(),
  }),
  useOptionalSettingsScope: () => null,
}));
vi.mock("../../state/environments", async (original) => ({
  ...(await original<typeof import("../../state/environments")>()),
  useEnvironments: () => ({ environments: [] }),
  usePrimaryEnvironment: () => null,
  usePrimaryEnvironmentId: () => null,
}));
vi.mock("../../state/session", async (original) => ({
  ...(await original<typeof import("../../state/session")>()),
  useEnvironmentScope: () => true,
  useEnvironmentsWithScope: () => new Set(),
}));
vi.mock("../../hooks/useSettings", async (original) => ({
  ...(await original<typeof import("../../hooks/useSettings")>()),
  usePrimarySettingsAvailable: () => true,
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
  useMatches: ({ select }: { select: (matches: unknown) => unknown }) =>
    select([{ pathname: "/settings/general" }]),
  useLocation: ({ select }: { select: (location: unknown) => unknown }) =>
    select({ pathname: "/settings/general", hash: "", state: {}, search: {} }),
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}));

import { GeneralSettingsPanel } from "./SettingsPanels";
import { SnoozePresetsRow } from "./SnoozePresetsSettings";
import { changeLanguage } from "../../i18n";
let root: Screen;
let container: HTMLDivElement;

it("updates the actual General rows in both directions without remounting", async () => {
  await using _lifecycle = await setupLifecycle();

  await act(async () => root.rerender(<GeneralSettingsPanel />));
  expect(container.querySelector("#project-grouping h3")?.textContent).toBe(
    "Merge the same repository across environments",
  );
  const timeFormat = container.querySelector('[aria-label="Timestamp format"]');
  expect(timeFormat?.textContent).toBe("System default");
  await act(async () => {
    await changeLanguage("zh");
  });
  expect(container.querySelector("#project-grouping h3")?.textContent).toBe("跨环境合并同一仓库");
  expect(container.querySelector("#time-format h3")?.textContent).toBe("时间格式");
  expect(container.querySelector('[aria-label="时间格式"]')).toBe(timeFormat);
  expect(timeFormat?.textContent).toBe("跟随系统");
  expect(state.settings?.timestampFormat).toBe("locale");
  expect(state.update).not.toHaveBeenCalled();
  await act(async () => {
    await changeLanguage("en");
  });
  expect(container.querySelector("#project-grouping h3")?.textContent).toBe(
    "Merge the same repository across environments",
  );
  expect(container.querySelector("#time-format h3")?.textContent).toBe("Time format");
  const reset = container.querySelector<HTMLButtonElement>(
    '[aria-label="Reset Language to default"]',
  )!;
  expect(reset).not.toBeNull();
  await act(async () => reset.click());
  expect(state.update).toHaveBeenCalledWith({ languagePreference: "system" });
});

it.each([
  [null, "Automatic", "One line", false],
  [false, "One line", "Two lines", true],
  [true, "Two lines", "Automatic", null],
] as const)(
  "changes folder layout from %s (%s) to %s",
  async (current, displayed, choice, next) => {
    await using _lifecycle = await setupLifecycle();
    state.settings = { ...DEFAULT_UNIFIED_SETTINGS, boringSidebarMultilineRows: current };
    await act(async () => root.rerender(<GeneralSettingsPanel />));
    const control = root.getByRole("combobox", { name: "Two-line thread rows" });
    await expect.element(control).toHaveTextContent(displayed);
    await control.click();
    await page.getByRole("option", { name: choice, exact: true }).click();
    expect(state.update).toHaveBeenCalledExactlyOnceWith({ boringSidebarMultilineRows: next });
  },
);

it("switches thread layout from the first Sidebar row without changing repository merging", async () => {
  await using _lifecycle = await setupLifecycle();
  state.settings = {
    ...DEFAULT_UNIFIED_SETTINGS,
    boringSidebarEnabled: true,
    legacySidebarEnabled: false,
    sidebarProjectGroupingMode: "separate",
  };
  await act(async () => root.rerender(<GeneralSettingsPanel />));
  expect(container.querySelector("#sidebar h2")?.textContent).toBe("Sidebar");
  expect(container.querySelector("#boring-sidebar h3")?.textContent).toBe("Thread layout");
  const layoutRow = container.querySelector("#boring-sidebar");
  const navigationRow = container.querySelector("#navigation-entries");
  expect(layoutRow).not.toBeNull();
  expect(navigationRow).not.toBeNull();
  expect(
    layoutRow!.compareDocumentPosition(navigationRow!) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  const layout = container.querySelector<HTMLElement>('button[aria-label="Thread layout"]')!;
  expect(layout).not.toBeNull();
  expect(layout.textContent).toContain("By project");
  expect(
    container
      .querySelector<HTMLElement>(
        '[role="switch"][aria-label="Merge the same repository across environments"]',
      )
      ?.getAttribute("aria-checked"),
  ).toBe("false");
  expect(container.textContent).toContain(
    "Group threads into collapsible project folders, or show a flat list by time. Pinned threads stay at the top.",
  );
  await userEvent.click(layout);
  const flatOption = Array.from(document.querySelectorAll('[role="option"]')).find((option) =>
    option.textContent?.includes("Flat list"),
  );
  expect(flatOption).toBeTruthy();
  await userEvent.click(flatOption as HTMLElement);
  expect(state.update).toHaveBeenCalledExactlyOnceWith({
    boringSidebarEnabled: false,
    legacySidebarEnabled: false,
  });
  expect(state.update.mock.calls[0]?.[0]).not.toHaveProperty("sidebarProjectGroupingMode");

  state.settings = {
    ...DEFAULT_UNIFIED_SETTINGS,
    boringSidebarEnabled: false,
    legacySidebarEnabled: false,
  };
  state.update.mockClear();
  await act(async () => root.rerender(<GeneralSettingsPanel key="flat" />));
  expect(
    container.querySelector<HTMLElement>('button[aria-label="Thread layout"]')?.textContent,
  ).toContain("Flat list");
  expect(container.querySelector('[aria-label="Two-line thread rows"]')).toBeNull();

  state.settings = {
    ...DEFAULT_UNIFIED_SETTINGS,
    boringSidebarEnabled: false,
    legacySidebarEnabled: true,
  };
  await act(async () => {
    await changeLanguage("zh");
  });
  await act(async () => root.rerender(<GeneralSettingsPanel key="legacy-zh" />));
  expect(container.querySelector("#boring-sidebar h3")?.textContent).toBe("会话布局");
  const translated = container.querySelector<HTMLElement>('button[aria-label="会话布局"]')!;
  expect(translated.textContent).toContain("按项目显示");
  expect(container.textContent).toContain(
    "按项目文件夹分组显示会话，或按时间平铺显示。置顶会话保留在顶部。",
  );
  expect(container.textContent).toContain("会话双行显示");
});

it("quits the desktop from General only after confirmation", async () => {
  await using _lifecycle = await setupLifecycle();
  const quitApplication = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("desktopBridge", {
    quitApplication,
    getLocalEnvironmentEnabled: () => true,
    getLocalEnvironmentBootstraps: () => [],
  });
  state.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await act(async () => root.rerender(<GeneralSettingsPanel />));
  const quit = root.getByRole("button", { name: "Quit C3 Code completely" });
  await userEvent.click(quit);
  expect(quitApplication).not.toHaveBeenCalled();
  await userEvent.click(quit);
  expect(quitApplication).toHaveBeenCalledTimes(1);
});

it("keeps an uncommitted snooze amount and field focus while changing language", async () => {
  state.settings = {
    ...DEFAULT_UNIFIED_SETTINGS,
    snoozePresets: [{ kind: "after", minutes: 60 }],
  };
  state.update.mockReset();
  await changeLanguage("en");
  await using language = new AsyncDisposableStack();
  language.defer(() => changeLanguage("en").then(() => {}));
  await using screen = await renderTestUi(<SnoozePresetsRow />);
  const amount = screen.getByRole("textbox", { name: "Amount" });
  await userEvent.click(amount);
  await userEvent.fill(amount, "12");
  await expect.element(amount).toHaveValue("12");
  const input = amount.element();
  await act(() => changeLanguage("zh"));
  const translated = screen.getByRole("textbox", { name: "数量" });
  expect(translated.element()).toBe(input);
  await expect.element(translated).toHaveFocus();
  await expect.element(translated).toHaveValue("12");
  expect(state.update).not.toHaveBeenCalled();
  await userEvent.keyboard("{Enter}");
  expect(state.update).toHaveBeenCalledExactlyOnceWith(
    { snoozePresets: [{ kind: "after", minutes: 720 }] },
    { onFailed: expect.any(Function) },
  );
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

  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  state.settings = { ...DEFAULT_UNIFIED_SETTINGS, languagePreference: "zh" };
  state.update.mockClear();
  await changeLanguage("en");
  container = document.createElement("div");
  document.body.append(container);
  root = renderStack.use(await renderTestUi(null, { container: container, router: false }));

  renderStack = stack.move();
  return renderStack;
}
