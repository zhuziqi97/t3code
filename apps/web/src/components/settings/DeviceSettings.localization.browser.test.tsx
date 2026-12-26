import "~/index.css";
import { act, render as renderTestUi, type Screen } from "../../../test/render";
import { type ReactNode } from "react";

import { expect, it, vi } from "vite-plus/test";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { RegistryContext } from "@effect/atom-react";
import { appAtomRegistry } from "~/rpc/atomRegistry";
const deviceState = Atom.make<AsyncResult.AsyncResult<DeviceServiceState>>(AsyncResult.initial());
import * as Cause from "effect/Cause";
import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_UNIFIED_SETTINGS,
  type UnifiedSettings,
} from "@t3tools/contracts/settings";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type DeviceServiceState } from "@t3tools/contracts/device";

const api = vi.hoisted(() => ({
  configure: vi.fn(),
  list: vi.fn(),
  update: vi.fn(),
  test: vi.fn(),
  toast: vi.fn(),
  allowed: true,
  device: null as DeviceServiceState | null,
  settings: null as UnifiedSettings | null,
}));
vi.mock("../../env", async (original) => ({
  ...(await original<typeof import("../../env")>()),
  isElectron: false,
}));
vi.mock("../../hooks/useSettings", async (original) => ({
  ...(await original<typeof import("../../hooks/useSettings")>()),
  useClientSettings: (selector: (settings: typeof DEFAULT_CLIENT_SETTINGS) => unknown) =>
    selector(DEFAULT_CLIENT_SETTINGS),
  useClientSettingsHydrated: () => true,
  useUpdatePrimarySettings: () => vi.fn(),
  getClientSettings: () => DEFAULT_CLIENT_SETTINGS,
  persistClientSettingsUpdate: vi.fn(),
}));
vi.mock("../../state/device", async (original) => ({
  ...(await original<typeof import("../../state/device")>()),
  deviceEnvironment: {
    configure: api.configure,
    list: api.list,
    testHost: api.test,
    state: () => deviceState,
  },
  useDeviceState: () => ({ loaded: true, state: api.device }),
}));
vi.mock("../../state/server", async (original) => ({
  ...(await original<typeof import("../../state/server")>()),
  serverEnvironment: { updateSettings: api.update },
}));
vi.mock("../../state/use-atom-command", async (original) => ({
  ...(await original<typeof import("../../state/use-atom-command")>()),
  useAtomCommand: (command: unknown) => command,
}));
vi.mock("../../state/session", async (original) => ({
  ...(await original<typeof import("../../state/session")>()),
  useEnvironmentScope: () => api.allowed,
  readEnvironmentScope: () => api.allowed,
}));
vi.mock("../../state/preview", async (original) => ({
  ...(await original<typeof import("../../state/preview")>()),
  previewEnvironment: { clearProfile: vi.fn() },
}));
vi.mock("../../state/entities", async (original) => ({
  ...(await original<typeof import("../../state/entities")>()),
  useServerConfigs: () => new Map(),
}));
vi.mock("../../state/environments", async (original) => ({
  ...(await original<typeof import("../../state/environments")>()),
  useEnvironments: () => ({ environments: [], isReady: true }),
  usePrimaryEnvironment: () => null,
}));
vi.mock("../preview/previewBridge", async (original) => ({
  ...(await original<typeof import("../preview/previewBridge")>()),
  previewBridge: { listBrowserImportSources: vi.fn() },
}));
vi.mock("../ui/toast", async (original) => ({
  ...(await original<typeof import("../ui/toast")>()),
  toastManager: { add: api.toast },
}));
vi.mock("./ProjectDefaultsSettings", async (original) => ({
  ...(await original<typeof import("./ProjectDefaultsSettings")>()),
  ProjectDefaultsSettings: () => null,
}));
vi.mock("./SettingsScopeContext", async (original) => ({
  ...(await original<typeof import("./SettingsScopeContext")>()),
  useSettingsScope: () => ({
    scope: { kind: "all" },
    search: {},
    environment: environments[0],
    environments,
    connectedEnvironments: environments,
  }),
}));
vi.mock("./useScopedSettings", async (original) => ({
  ...(await original<typeof import("./useScopedSettings")>()),
  useScopedSettings: () => api.settings,
  useUpdateScopedSettings: () => vi.fn(),
  useScopedSettingsMixed: () => false,
}));
vi.mock("./settingsLayout", async (original) => ({
  ...(await original<typeof import("./settingsLayout")>()),
  SettingsRow: ({
    title,
    description,
    control,
    resetAction,
    children,
    status,
  }: {
    title: ReactNode;
    description: ReactNode;
    control: ReactNode;
    resetAction: ReactNode;
    children: ReactNode;
    status: ReactNode;
  }) => (
    <section>
      {title}
      {description}
      {resetAction}
      {control}
      {status}
      {children}
    </section>
  ),
  SettingsSection: ({
    title,
    headerAction,
    children,
  }: {
    title: ReactNode;
    headerAction: ReactNode;
    children: ReactNode;
  }) => (
    <section>
      {title}
      {headerAction}
      {children}
    </section>
  ),
  SettingsUnavailableGroup: ({
    message,
    children,
  }: {
    message: ReactNode;
    children: ReactNode;
  }) => (
    <section>
      {message}
      {children}
    </section>
  ),
  SettingResetButton: () => null,
  SettingsPageContainer: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));

import { changeLanguage } from "../../../test/changeLanguage";
import { BrowserSettingsPanel, DevicesSettingsPanel } from "./IntegrationsSettings";
function IntegrationsSettingsPanel() {
  return (
    <>
      <BrowserSettingsPanel />
      <DevicesSettingsPanel />
    </>
  );
}
import { DeviceSourcesSettings } from "./DeviceSourcesSettings";

const ids = [EnvironmentId.make("native-a"), EnvironmentId.make("native-b")];
const environments = ids.map((environmentId, index) => ({
  environmentId,
  label: index === 0 ? "Native A" : "Native B",
  connection: { phase: "connected" },
  get serverConfig() {
    return { settings: api.settings };
  },
}));
const host = { kind: "ssh" as const, id: "raw-host", label: "Raw host", target: "user@raw-host" };
const readyState: DeviceServiceState = {
  hosts: [
    {
      id: "local",
      kind: "local",
      label: "Raw local",
      hubInstalled: true,
      agentDeviceInstalled: true,
      platforms: [{ platform: "ios", available: true }],
      tools: {
        hub: { requiredVersion: "2.0.0", runningVersion: null, installedVersions: ["1.0.0"] },
        agent: { requiredVersion: "9.0.0", runningVersion: null, installedVersions: [] },
      },
    },
  ],
  hostStatus: "ready",
  hostStatuses: {},
  devices: [],
  sessions: [],
  onboardingCompleted: true,
  agentAccessEnabled: false,
  hubBasePath: "/api/device-hub",
  revision: 0,
  supportsToolUpdate: true,
  supportsToolInspection: true,
};
let root: Screen;
let container: HTMLDivElement;

const render = async (node: ReactNode) => {
  appAtomRegistry.set(deviceState, AsyncResult.success(api.device!));
  await root.rerender(
    <RegistryContext.Provider value={appAtomRegistry}>{node}</RegistryContext.Provider>,
  );
};
const language = async (lang: "en" | "zh") => await act(async () => changeLanguage(lang));
function button(label: string) {
  const result = [
    ...document.querySelectorAll<HTMLElement>('button, [role="switch"], [role="menuitem"]'),
  ].find((node) => node.getAttribute("aria-label") === label || node.textContent?.trim() === label);
  expect(result, label).toBeDefined();
  return result! as HTMLButtonElement;
}
const click = async (label: string) => await act(async () => button(label).click());
const field = (label: string) => {
  const result = [...document.querySelectorAll("label")]
    .find((node) => node.querySelector("span")?.textContent === label)
    ?.querySelector("input");
  expect(result, label).toBeDefined();
  return result!;
};
const type = async (input: HTMLInputElement, value: string) =>
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

it("updates all selected environments once and reports a pending partial failure in the current language", async () => {
  await using _lifecycle = await setupLifecycle();

  api.settings = { ...api.settings!, enableDeviceSupport: false };
  api.device = { ...readyState, hostStatus: "disabled" };
  const a = deferred<AsyncResult.AsyncResult<undefined, string>>();
  const b = deferred<AsyncResult.AsyncResult<undefined, string>>();
  api.configure.mockImplementation(({ environmentId }: { environmentId: EnvironmentId }) =>
    environmentId === ids[0] ? a.promise : b.promise,
  );
  await render(<IntegrationsSettingsPanel />);
  await click("Device hub");
  expect(api.configure).toHaveBeenCalledTimes(2);
  await language("zh");
  expect(button("设备中心").getAttribute("aria-disabled")).toBe("true");
  expect(api.configure).toHaveBeenCalledTimes(2);
  await act(async () => {
    a.resolve(AsyncResult.success(undefined));
    b.resolve(AsyncResult.failure(Cause.fail("Raw failure")));
  });
  expect(api.configure.mock.calls).toEqual(
    ids.map((environmentId) => [
      { environmentId, input: { enabled: true, onboardingCompleted: true } },
    ]),
  );
  expect(api.toast).toHaveBeenCalledExactlyOnceWith({
    type: "error",
    title: "部分环境未保存设备设置",
    description: "无法更新 Native B。",
  });
});

it("retranslates a retained update failure without repeating its native tool update", async () => {
  await using _lifecycle = await setupLifecycle();

  api.list.mockResolvedValue(AsyncResult.failure(Cause.fail("Raw failure")));
  await render(<IntegrationsSettingsPanel />);
  await click("Device hub: version 1.0.0. Show details");
  await click("Update to v2.0.0");
  expect(api.list).toHaveBeenCalledExactlyOnceWith({
    environmentId: ids[0],
    input: { updateTool: "hub" },
  });
  expect(document.body.textContent).toContain(
    "Update failed. Check this host's network connection and try again.",
  );
  await language("zh");
  expect(document.body.textContent).toContain("更新失败，请检查此主机的网络连接后重试。");
  expect(api.list).toHaveBeenCalledOnce();
  await click("更新至 v2.0.0");
  expect(api.list).toHaveBeenCalledTimes(2);
  expect(api.list.mock.calls[1]).toEqual([{ environmentId: ids[0], input: { updateTool: "hub" } }]);
});

it("preserves a pending host draft after partial save failure and closes only after a successful retry", async () => {
  await using _lifecycle = await setupLifecycle();

  const pending = deferred<AsyncResult.AsyncResult<undefined, string>>();
  api.update.mockReturnValue(pending.promise);
  await render(<DeviceSourcesSettings supportsEas={false} supportsSimlock={false} />);
  await click("Add source");
  await click("Machine over SSH");
  const name = field("Name");
  await type(name, "Raw new host");
  await type(field("SSH target"), "dev@new-host");
  await click("Save host");
  expect(api.update).toHaveBeenCalledTimes(2);
  await language("zh");
  expect(field("名称")).toBe(name);
  expect(name.value).toBe("Raw new host");
  expect(button("保存主机").disabled).toBe(true);
  expect(api.update).toHaveBeenCalledTimes(2);
  await act(async () => pending.resolve(AsyncResult.failure(Cause.fail("Raw failure"))));
  expect(name.isConnected).toBe(true);
  expect(button("保存主机").disabled).toBe(false);
  expect(api.toast).toHaveBeenCalledExactlyOnceWith({
    type: "error",
    title: "未能在所有环境保存设备主机",
    description: "Native A: Raw failure\nNative B: Raw failure",
  });
  const native = api.update.mock.calls[0]![0].input.patch.deviceHosts[0];
  expect(native).toMatchObject({ label: "Raw new host", target: "dev@new-host" });
  api.update.mockResolvedValue(AsyncResult.success(undefined));
  await click("保存主机");
  expect(api.update).toHaveBeenCalledTimes(4);
  expect(api.update.mock.calls[2]).toEqual(api.update.mock.calls[0]);
  expect(api.update.mock.calls[3]).toEqual(api.update.mock.calls[1]);
  expect(name.isConnected).toBe(false);
});

it("reports host connection results in the current language without repeating probes", async () => {
  await using _lifecycle = await setupLifecycle();

  api.settings = { ...api.settings!, deviceHosts: [host] };
  const pending = deferred<
    AsyncResult.AsyncResult<
      {
        id: string;
        label: string;
        kind: "local";
        platforms: [];
        hubInstalled: boolean;
        agentDeviceInstalled: boolean;
      },
      string
    >
  >();
  api.test.mockReturnValue(pending.promise);
  await render(<DeviceSourcesSettings supportsEas={false} supportsSimlock={false} />);
  await click("More");
  await click("Test connection");
  expect(api.test).toHaveBeenCalledTimes(2);
  await language("zh");
  expect(api.test).toHaveBeenCalledTimes(2);
  await act(async () =>
    pending.resolve(
      AsyncResult.success({
        ...host,
        kind: "local",
        platforms: [],
        hubInstalled: true,
        agentDeviceInstalled: false,
      }),
    ),
  );
  expect(api.toast).toHaveBeenCalledExactlyOnceWith({
    type: "success",
    title: "Raw host：连接检查通过",
    description: "在每个选中的环境中均已连接或本机已可用。",
  });
  expect(api.test.mock.calls).toEqual(ids.map((environmentId) => [{ environmentId, input: host }]));
});

let renderStack: AsyncDisposableStack;
async function setupLifecycle() {
  await using stack = new AsyncDisposableStack();
  renderStack = stack;
  stack.defer(async () => {
    await act(async () => root.unmount());
    container.remove();
    await changeLanguage("en");
    Reflect.deleteProperty(HTMLElement.prototype, "getAnimations");
    vi.unstubAllGlobals();
  });

  Object.defineProperty(HTMLElement.prototype, "getAnimations", {
    configurable: true,
    value: () => [],
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  await changeLanguage("en");
  api.allowed = true;
  api.device = readyState;
  api.settings = { ...DEFAULT_UNIFIED_SETTINGS, enableDeviceSupport: true, deviceHosts: [] };
  for (const fn of [api.configure, api.list, api.update, api.test])
    fn.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  api.toast.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = renderStack.use(await renderTestUi(null, { container: container, router: false }));

  renderStack = stack.move();
  return renderStack;
}
