import type { ComponentProps } from "react";
import "~/index.css";
import { act, render as renderTestUi, type Screen } from "../../../test/render";
import { type ReactNode } from "react";

import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type AcpRegistrySearchAgent } from "@t3tools/contracts/acpRegistry";

const state = vi.hoisted(() => ({
  persist: vi.fn(),
  mutationFor: vi.fn(),
  prepare: vi.fn(),
  agents: [] as AcpRegistrySearchAgent[],
}));
vi.mock("../../hooks/useSettings", () => ({
  useEnvironmentSettings: () => ({ providerInstances: {}, secretProviders: {} }),
  usePersistEnvironmentProviderInstanceMutation: (id: EnvironmentId) => {
    state.mutationFor(id);
    return state.persist;
  },
}));
vi.mock("../../state/managedPolicy", () => ({
  useManagedPolicy: () => undefined,
}));
vi.mock("../../state/session", () => ({
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock("../../state/server", async () => {
  const { Atom } = await import("effect/reactivity");
  const providers = Atom.make([]);
  const config = Atom.make({ secretReferences: false });
  return {
    EMPTY_SERVER_PROVIDERS: [],
    providersIgnoringCheckedAtAtom: () => providers,
    serverEnvironment: {
      providersValueAtom: () => providers,
      configValueAtom: () => config,
      searchAcpRegistry: () => "controlled-search",
      prepareAcpRegistryAgent: state.prepare,
    },
  };
});
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({
    data: { agents: state.agents },
    isPending: false,
    error: null,
    refresh: vi.fn(),
  }),
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) => command,
}));
vi.mock("./settingsLayout", () => ({
  SettingsRow: ({
    title,
    description,
    status,
    control,
    children,
  }: {
    title: ReactNode;
    description: ReactNode;
    status: ReactNode;
    control: ReactNode;
    children: ReactNode;
  }) => (
    <section>
      {title}
      {description}
      {status}
      {control}
      {children}
    </section>
  ),
}));
vi.mock("../ui/toast", () => ({
  toastManager: { add: vi.fn() },
}));
import { changeLanguage } from "../../i18n";
import { AddProviderInstanceDialog } from "./AddProviderInstanceDialog";
import { AcpRegistrySearchStep, useAcpRegistrySearch } from "./AcpRegistrySearchStep";
function RegistrySearchFixture(
  props: Omit<ComponentProps<typeof AcpRegistrySearchStep>, "registry">,
) {
  const registry = useAcpRegistrySearch(props.environmentId, true);
  return <AcpRegistrySearchStep {...props} registry={registry} />;
}

const environmentId = EnvironmentId.make("controlled-environment");
let root: Screen;
let container: HTMLDivElement;

const render = async (node: ReactNode) => await act(async () => root.rerender(node));
const switchLanguage = async (language: "en" | "zh") =>
  await act(async () => changeLanguage(language));
const type = async (input: HTMLInputElement, value: string) =>
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const button = (label: string) => {
  const node = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (element) => element.textContent?.trim() === label,
  );
  expect(node, label).toBeDefined();
  return node!;
};
const click = async (node: HTMLElement) => await act(async () => node.click());
const input = (id: string) => document.getElementById(id) as HTMLInputElement;

it("keeps wizard identity and config drafts and creates the instance on the original environment", async () => {
  await using _lifecycle = await setupLifecycle();

  const onOpenChange = vi.fn();
  await render(
    <AddProviderInstanceDialog
      open
      signInAfterAdding={false}
      offerChatGptAccount={false}
      environmentId={environmentId}
      environmentLabel="User host"
      onOpenChange={onOpenChange}
    />,
  );
  const steps = () => [...document.querySelectorAll<HTMLButtonElement>("ol button[aria-label]")];
  expect(steps()).toHaveLength(2);
  expect(steps()[0]!.getAttribute("aria-current")).toBe("step");
  await click(
    [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find((node) =>
      node.textContent?.includes("Codex"),
    )!,
  );
  await click(steps()[1]!);
  expect(steps()[1]!.getAttribute("aria-current")).toBe("step");
  await click(button("Advanced"));
  await type(input("add-provider-label"), "Work team");
  await type(input("add-provider-instance-id"), "invalid id");
  await click(button("Add provider"));
  expect(document.body.textContent).toContain("Start the ID with a letter");
  await click(steps()[0]!);
  expect(steps()[0]!.getAttribute("aria-current")).toBe("step");
  await click(steps()[1]!);
  await switchLanguage("zh");
  expect(input("add-provider-instance-id").getAttribute("aria-invalid")).toBe("true");
  expect(input("add-provider-label").value).toBe("Work team");
  expect(input("add-provider-instance-id").value).toBe("invalid id");
  expect(state.persist).not.toHaveBeenCalled();
  await type(input("add-provider-instance-id"), "codex_work");
  await type(input("add-provider-codex-binaryPath"), "/controlled/codex");
  await act(async () => input("add-provider-codex-binaryPath").blur());
  await switchLanguage("en");
  expect(input("add-provider-codex-binaryPath").value).toBe("/controlled/codex");
  expect(state.persist).not.toHaveBeenCalled();
  await click(button("Add provider"));
  expect(state.persist).toHaveBeenCalledExactlyOnceWith({
    operation: "create",
    instanceId: "codex_work",
    instance: {
      driver: "codex",
      enabled: true,
      displayName: "Work team",
      config: { binaryPath: "/controlled/codex", setupMode: "existing" },
    },
  });
  expect(state.mutationFor.mock.calls.every(([id]) => id === environmentId)).toBe(true);
  expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
});

it("keeps a pending ACP preparation through language changes and returns the original agent data", async () => {
  await using _lifecycle = await setupLifecycle();

  const agent: AcpRegistrySearchAgent = {
    id: "raw-agent",
    name: "Original agent",
    version: "1.2.3",
    description: "Provider description",
    authors: [],
    license: "MIT",
    website: null,
    repository: null,
    icon: null,
    distribution: "npx",
    integrity: "registry",
  };
  state.agents = [agent];
  let resolve!: (value: unknown) => void;
  state.prepare.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const onPrepared = vi.fn();
  await render(
    <RegistrySearchFixture
      environmentId={environmentId}
      providerInstances={{}}
      onPrepared={onPrepared}
      onManualConfiguration={vi.fn()}
      onLocalConfiguration={vi.fn()}
    />,
  );
  await click(
    document.querySelector<HTMLButtonElement>('button[aria-label="Choose Original agent"]')!,
  );
  expect(state.prepare).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { agentId: "raw-agent" },
  });
  await switchLanguage("zh");
  expect(container.textContent).toContain("正在准备");
  expect(container.textContent).toContain("Original agent");
  expect(container.textContent).toContain("Provider description");
  expect(onPrepared).not.toHaveBeenCalled();
  await act(async () =>
    resolve({
      _tag: "Success",
      value: { agentId: "raw-agent", version: "2.0.0", distribution: "binary", prepared: true },
    }),
  );
  expect(onPrepared).toHaveBeenCalledExactlyOnceWith({
    ...agent,
    version: "2.0.0",
    distribution: "binary",
  });
  expect(state.prepare).toHaveBeenCalledTimes(1);
});

let renderStack: AsyncDisposableStack;
async function setupLifecycle() {
  await using stack = new AsyncDisposableStack();
  renderStack = stack;
  stack.defer(async () => {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(Element.prototype, "getAnimations");
    await changeLanguage("en");
    vi.unstubAllGlobals();
  });

  Element.prototype.getAnimations = () => [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  await changeLanguage("en");
  state.persist.mockReset().mockResolvedValue({ _tag: "Success", value: undefined });
  state.prepare.mockReset();
  state.mutationFor.mockClear();
  state.agents = [];
  container = document.createElement("div");
  document.body.append(container);
  root = renderStack.use(await renderTestUi(null, { container: container, router: false }));

  renderStack = stack.move();
  return renderStack;
}
