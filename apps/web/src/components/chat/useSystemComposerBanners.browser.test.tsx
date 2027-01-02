import { toastManager } from "../ui/toast";
import * as Effect from "effect/Effect";
import { connectConveneComputer } from "../../connection/onboarding";
import { environmentCatalog } from "../../connection/catalog";
import {
  BearerConnectionProfile,
  BearerConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useComposerDraftStore } from "../../composerDraftStore";
import * as Option from "effect/Option";
import type { EnvironmentPresentation } from "../../state/environments";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { EnvironmentReconnectActions, useSystemComposerBanners } from "./useSystemComposerBanners";

it("keeps the retry control mounted and rightmost while distinguishing automatic wait, active retry, and disconnecting", async () => {
  const onRetry = vi.fn();
  await using screen = await render(
    <EnvironmentReconnectActions phase="reconnecting" disconnectAction={null} onRetry={onRetry} />,
  );
  const retry = screen.getByRole("button", { name: "Retry now" });
  const control = retry.element();
  expect(screen.getByRole("button").elements()).toEqual([control]);
  await retry.click();
  expect(onRetry).toHaveBeenCalledOnce();

  await screen.rerender(
    <EnvironmentReconnectActions
      phase="reconnecting"
      attempting
      disconnectAction={<button type="button">Disconnect</button>}
      onRetry={onRetry}
    />,
  );
  const retrying = screen.getByRole("button", { name: "Retrying…", exact: true });
  expect(retrying.element()).toBe(control);
  await expect.element(retrying).toBeDisabled();
  expect(retrying.element().getAttribute("aria-busy")).toBe("true");
  expect(screen.getByRole("button").elements()).toEqual([
    screen.getByRole("button", { name: "Disconnect" }).element(),
    control,
  ]);

  await screen.rerender(
    <EnvironmentReconnectActions
      phase="reconnecting"
      disconnecting
      disconnectAction={<button type="button">Disconnect</button>}
      onRetry={onRetry}
    />,
  );
  const waitingWhileDisconnecting = screen.getByRole("button", { name: "Retry now", exact: true });
  await expect.element(waitingWhileDisconnecting).toBeDisabled();
  expect(waitingWhileDisconnecting.element().getAttribute("aria-busy")).toBeNull();

  await screen.rerender(
    <EnvironmentReconnectActions phase="error" disconnectAction={null} onRetry={onRetry} />,
  );
  const reconnect = screen.getByRole("button", { name: "Reconnect", exact: true });
  await expect.element(reconnect).toBeEnabled();
  expect(screen.getByRole("button").elements()).toEqual([control]);
});

const environmentId = EnvironmentId.make("desk");
const connectionId = "convene-desktop:device:runner";

function route(id: string, managed: boolean) {
  const target = { environmentId, connectionId: id, label: "Desk" };
  return {
    target: new BearerConnectionTarget(target),
    profile: Option.some(
      new BearerConnectionProfile({
        ...target,
        httpBaseUrl: "http://127.0.0.1:3456/",
        wsBaseUrl: "ws://127.0.0.1:3456/ws",
        ...(managed ? { authorization: "convene" as const, desktopTxy: "only" as const } : {}),
      }),
    ),
  };
}

function Banner({ ids }: { ids: string[] }) {
  const activeEnvironment: EnvironmentPresentation = {
    environmentId,
    label: "Desk",
    displayUrl: null,
    relayManaged: false,
    pinned: false,
    entry: {
      ...route("saved", false),
      enabled: true,
      alternateRoutes: ids.map((id) => route(id, true)),
    },
    connection: { phase: "error", error: null, traceId: null },
    serverConfig: null,
    refusedRouteIds: [],
  };
  const items = useSystemComposerBanners({
    activeEnvironment,
    activeEnvironmentUnavailable: true,
    activeEnvironmentUnavailableState: activeEnvironment,
    activeThreadEnvironmentId: environmentId,
    serverConfig: null,
    hasMultipleRegisteredEnvironments: false,
    automaticEnvironment: false,
    autoUpdateEnvironments: [],
  });
  return <>{items[0]?.actions}</>;
}

function setup() {
  let revoke: ((id: string) => void) | undefined;
  const bridge = {
    get: vi.fn().mockResolvedValue({ deviceId: "device" }),
    onRevoked: (listener: (id: string) => void) => {
      revoke = listener;
      return () => {
        revoke = undefined;
      };
    },
    open: vi.fn(),
    close: vi.fn().mockResolvedValue(undefined),
  };
  vi.stubGlobal("desktopBridge", { conveneAccount: bridge });
  return {
    bridge,
    revoke: () => revoke?.("device"),
    [Symbol.dispose]: () => vi.unstubAllGlobals(),
  };
}

const replacement = {
  connectionId,
  httpBaseUrl: "http://127.0.0.1:6789/",
  accessToken: "test",
  transport: "CLOUD",
};

it("replaces a stale managed route once without retrying a saved alternate", async () => {
  using fixture = setup();
  const target = scopeThreadRef(environmentId, ThreadId.make("offline"));
  const drafts = useComposerDraftStore.getState();
  using _draft = { [Symbol.dispose]: () => drafts.clearComposerContent(target) };
  drafts.setPrompt(target, "unsent");
  using ordinary = vi.spyOn(environmentCatalog.retryNow, "run").mockReturnValue(Effect.void);
  using register = vi
    .spyOn(connectConveneComputer, "run")
    .mockReturnValue(Effect.succeed(environmentId));
  const { bridge } = fixture;
  const pending = Promise.withResolvers<typeof replacement>();
  bridge.open.mockReturnValue(pending.promise);
  await using screen = await render(<Banner ids={[connectionId]} />);
  const retry = screen.getByRole("button", { name: "Reconnect", exact: true });
  await retry.click();
  const retrying = screen.getByRole("button", { name: "Retrying…", exact: true });
  await expect.element(retrying).toBeDisabled();
  drafts.setPrompt(target, "edited while reconnecting");
  pending.resolve(replacement);
  await expect.element(retry).toBeEnabled();
  expect(drafts.getComposerDraft(target)?.prompt).toBe("edited while reconnecting");
  expect(bridge.open).toHaveBeenCalledExactlyOnceWith({
    runnerId: "runner",
    expectedDeviceId: "device",
    expectedEnvironmentId: environmentId,
  });
  expect(register).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
    ...replacement,
    label: "Desk",
    expectedEnvironmentId: environmentId,
  });
  expect(bridge.close).not.toHaveBeenCalled();
  expect(ordinary).not.toHaveBeenCalled();
  await screen.rerender(<Banner ids={[]} />);
  await retry.click();
  expect(ordinary).toHaveBeenCalledExactlyOnceWith(expect.anything(), environmentId);
});

it("refuses ambiguous, foreign and denied routes and cleans up only its own failed registration", async () => {
  using fixture = setup();
  using ordinary = vi.spyOn(environmentCatalog.retryNow, "run").mockReturnValue(Effect.void);
  using register = vi
    .spyOn(connectConveneComputer, "run")
    .mockReturnValue(Effect.succeed(environmentId));
  const { bridge } = fixture;
  const foreign = "convene-desktop:other:runner";
  using toast = vi.spyOn(toastManager, "add").mockReturnValue("test");
  await using screen = await render(<Banner ids={[connectionId, foreign]} />, { locale: "zh" });
  const retry = screen.getByRole("button", { name: "重新连接", exact: true });
  await retry.click();
  await screen.rerender(<Banner ids={[foreign]} />);
  await retry.click();
  await expect.element(retry).toBeEnabled();
  expect(bridge.open).not.toHaveBeenCalled();
  await screen.rerender(<Banner ids={[connectionId]} />);
  bridge.open
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ unavailableAt: "open" })
    .mockResolvedValueOnce({ unavailableAt: "relay" })
    .mockResolvedValueOnce({ unavailableAt: "activation" })
    .mockResolvedValueOnce({ ...replacement, connectionId: foreign })
    .mockResolvedValueOnce(replacement);
  register.mockReturnValueOnce(Effect.interrupt);
  for (const description of [
    "访问此电脑的请求被拒绝。",
    "无法建立会话，请稍后再连接。",
    "云中继暂时不可用，请稍后再连接。",
    "会话激活失败，请稍后再连接。",
  ]) {
    await retry.click();
    await expect.element(retry).toBeEnabled();
    expect(toast).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: expect.stringContaining("Desk"), description }),
    );
  }
  for (let i = 0; i < 2; i++) {
    await retry.click();
    await expect.element(retry).toBeEnabled();
  }
  expect(bridge.open).toHaveBeenCalledTimes(6);
  expect(toast).toHaveBeenLastCalledWith(
    expect.objectContaining({
      description: "无法验证或注册此电脑，请在 Convene 设置中核对目标电脑。",
    }),
  );
  expect(register).toHaveBeenCalledOnce();
  expect(bridge.close).toHaveBeenCalledExactlyOnceWith("runner", replacement.httpBaseUrl);
  expect(ordinary).not.toHaveBeenCalled();
});

it("does not register a session returned after device revocation", async () => {
  using fixture = setup();
  using register = vi
    .spyOn(connectConveneComputer, "run")
    .mockReturnValue(Effect.succeed(environmentId));
  fixture.bridge.open.mockImplementation(async () => {
    fixture.revoke();
    return replacement;
  });
  await using screen = await render(<Banner ids={[connectionId]} />);
  const retry = screen.getByRole("button", { name: "Reconnect", exact: true });
  await retry.click();
  await expect.element(retry).toBeEnabled();
  expect(fixture.bridge.open).toHaveBeenCalledOnce();
  expect(register).not.toHaveBeenCalled();
  expect(fixture.bridge.close).toHaveBeenCalledExactlyOnceWith("runner", replacement.httpBaseUrl);
});

it("distinguishes automatic waiting from active retry in zh and clears the banner on connected", async () => {
  function FullBanner({
    connection,
    unavailable,
  }: {
    connection: EnvironmentPresentation["connection"];
    unavailable: boolean;
  }) {
    const activeEnvironment: EnvironmentPresentation = {
      environmentId,
      label: "Desk",
      displayUrl: null,
      relayManaged: false,
      pinned: false,
      entry: { ...route("saved", false), enabled: true },
      connection,
      serverConfig: null,
      refusedRouteIds: [],
    };
    const items = useSystemComposerBanners({
      activeEnvironment,
      activeEnvironmentUnavailable: unavailable,
      activeEnvironmentUnavailableState: unavailable ? activeEnvironment : null,
      activeThreadEnvironmentId: environmentId,
      serverConfig: null,
      hasMultipleRegisteredEnvironments: false,
      automaticEnvironment: false,
      autoUpdateEnvironments: [],
    });
    const item = items[0];
    return item ? (
      <div data-testid="banner">
        <span>{item.title}</span>
        {item.actions}
      </div>
    ) : null;
  }

  const onRetry = vi.spyOn(environmentCatalog.retryNow, "run").mockReturnValue(Effect.void);
  using _restore = { [Symbol.dispose]: () => onRetry.mockRestore() };
  await using screen = await render(
    <FullBanner
      unavailable
      connection={{ phase: "reconnecting", error: "Socket closed", traceId: null }}
    />,
    { locale: "zh" },
  );
  // Grace period suppresses warning initially; after it elapses or when error is shown:
  // Verify waiting vs active state directly via localized EnvironmentReconnectActions too.
  await screen.rerender(
    <FullBanner
      unavailable
      connection={{
        phase: "reconnecting",
        attempting: true,
        awaitingApproval: true,
        error: "Waiting",
        traceId: null,
      }}
    />,
  );
  const retrying = screen.getByRole("button", { name: "正在重试…", exact: true });
  await expect.element(retrying).toBeDisabled();

  await screen.rerender(
    <FullBanner
      unavailable
      connection={{
        phase: "reconnecting",
        awaitingApproval: true,
        error: "Waiting",
        traceId: null,
      }}
    />,
  );
  const retryNow = screen.getByRole("button", { name: "立即重试", exact: true });
  await expect.element(retryNow).toBeEnabled();
  await retryNow.click();
  expect(onRetry).toHaveBeenCalledOnce();

  await screen.rerender(
    <FullBanner
      unavailable={false}
      connection={{ phase: "connected", error: null, traceId: null }}
    />,
  );
  await expect.element(screen.getByTestId("banner")).not.toBeInTheDocument();
});
