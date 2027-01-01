import { RegistryContext } from "@effect/atom-react";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { revokedDesktopEnvironments } from "../../state/convene";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { UnreachableEnvironmentState } from "../ThreadRouteView";
import { type DesktopBridge, type DesktopConveneComputer } from "@t3tools/contracts/ipc";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { DesktopConveneComputers } from "./DesktopConveneComputers";

function fixture() {
  const listeners = new Set<(id: string) => void>();
  const account = {
    deviceId: "a",
    username: "Owner",
    displayName: null,
    base: "https://qa.invalid",
  };
  const bridge = {
    get: vi.fn<NonNullable<DesktopBridge["conveneAccount"]>["get"]>().mockResolvedValue(account),
    list: async (): Promise<ReadonlyArray<DesktopConveneComputer>> =>
      ["Home", "Office"].map((name) => ({
        name,
        runner_id: name,
        online: true,
        connection_id: null,
        client_version: null,
        last_seen_at: null,
        transport: "CLOUD" as const,
        sessionOpen: false,
      })),
    signIn: vi.fn(),
    cancelSignIn: vi.fn(),
    signOut: vi.fn(),
    close: vi.fn(),
    open: vi.fn(),
    onRevoked: (listener: (id: string) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  } satisfies NonNullable<DesktopBridge["conveneAccount"]>;
  return { bridge, revoke: () => listeners.forEach((listener) => listener("a")) };
}

it("drops the revoked directory even when the pending open fails and allows a fresh sign-in", async () => {
  const { bridge, revoke } = fixture();
  bridge.open.mockImplementation(async () => {
    revoke();
    throw new Error("403");
  });
  await using screen = await render(<DesktopConveneComputers bridge={bridge} environments={[]} />);
  await screen.getByRole("button", { name: "Connect", exact: true }).first().click();
  await expect
    .element(screen.getByText("Your Convene authorization expired. Sign in again."))
    .toBeVisible();
  expect(screen.getByText("Office").elements()).toHaveLength(0);
  await screen.getByRole("button", { name: "Sign in with Convene" }).click();
  expect(bridge.signIn).toHaveBeenCalledExactlyOnceWith("https://qa.invalid");
  expect(bridge.open).toHaveBeenCalledOnce();
  expect(bridge.open).toHaveBeenCalledWith({ runnerId: "Home", expectedDeviceId: "a" });
});

it("keeps other computers after denial or a temporary failure without replaying open", async () => {
  const { bridge } = fixture();
  bridge.open
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ unavailableAt: "relay" })
    .mockResolvedValueOnce({ unavailableAt: "open" })
    .mockResolvedValueOnce({ unavailableAt: "activation" });
  await using screen = await render(<DesktopConveneComputers bridge={bridge} environments={[]} />);
  const connect = screen.getByRole("button", { name: "Connect", exact: true }).first();
  await connect.click();
  await expect
    .element(screen.getByText("Home · Access to this computer was denied."))
    .toBeVisible();
  await connect.click();
  await expect
    .element(screen.getByText("Home · The cloud relay is unavailable. Try connecting again later."))
    .toBeVisible();
  await connect.click();
  await expect
    .element(screen.getByText("Home · Could not start a session. Try connecting again later."))
    .toBeVisible();
  await connect.click();
  await expect
    .element(
      screen.getByText("Home · The session could not be activated. Try connecting again later."),
    )
    .toBeVisible();
  expect(bridge.open).toHaveBeenCalledTimes(4);
  await screen.getByRole("button", { name: "Refresh" }).click();
  expect(bridge.open).toHaveBeenCalledTimes(4);
  await expect.element(screen.getByText("Office")).toBeVisible();
});

it("returns to sign-in if the initial directory request discovers revocation", async () => {
  const { bridge, revoke } = fixture();
  bridge.list = async () => {
    revoke();
    throw new Error("401");
  };
  await using screen = await render(<DesktopConveneComputers bridge={bridge} environments={[]} />, {
    locale: "zh",
  });
  await expect.element(screen.getByText("Convene 授权已失效，请重新登录。")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "使用 Convene 登录" })).toBeVisible();
});

it("guides only the revoked computer to Convene until sign-in succeeds", async () => {
  const home = EnvironmentId.make("home");
  const office = EnvironmentId.make("office");
  const { bridge } = fixture();
  const registry = AtomRegistry.make();
  const view = (environmentId: EnvironmentId) => (
    <RegistryContext.Provider value={registry}>
      <UnreachableEnvironmentState environmentId={environmentId} />
      <DesktopConveneComputers bridge={bridge} environments={[]} />
    </RegistryContext.Provider>
  );
  bridge.get.mockResolvedValue(null);
  await using screen = await render(view(home));
  const ordinary = screen.getByRole("link", { name: "Open Environments" });
  await expect.element(ordinary).toBeVisible();
  await act(() => registry.set(revokedDesktopEnvironments, new Set([home])));
  await expect
    .element(screen.getByRole("link", { name: "Sign in with Convene" }))
    .toHaveAttribute("href", "/settings/convene");
  await screen.rerender(view(office));
  await expect.element(ordinary).toBeVisible();
  await screen.rerender(view(home));
  bridge.signIn.mockResolvedValue({
    deviceId: "new",
    username: "Owner",
    displayName: null,
    base: "https://qa.invalid",
  });
  await screen.getByRole("button", { name: "Sign in with Convene" }).click();
  await expect.element(ordinary).toBeVisible();
});

it("cancels browser approval and reopens only on request", async () => {
  const { bridge } = fixture();
  bridge.get.mockResolvedValue(null);
  bridge.signIn.mockImplementation(
    () =>
      new Promise((resolve) => {
        bridge.cancelSignIn.mockImplementationOnce(async () => resolve(null));
      }),
  );
  await using screen = await render(<DesktopConveneComputers bridge={bridge} environments={[]} />);
  await screen.getByRole("button", { name: "Sign in with Convene" }).click();
  await screen.getByRole("button", { name: "Reopen browser" }).click();
  await screen.getByRole("button", { name: "Cancel" }).click();
  await expect.element(screen.getByRole("button", { name: "Sign in with Convene" })).toBeEnabled();
  await expect.element(screen.getByText("Sign-in cancelled.")).toBeVisible();
  bridge.signIn.mockRejectedValueOnce(new Error("exchange failed"));
  await screen.getByRole("button", { name: "Sign in with Convene" }).click();
  await expect.element(screen.getByText("Could not sign in. Try signing in again.")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Sign in with Convene" })).toBeEnabled();
  expect(screen.getByText("Sign-in cancelled.").elements()).toHaveLength(0);
  expect(bridge.signIn).toHaveBeenCalledTimes(3);
  expect(bridge.cancelSignIn).toHaveBeenCalledTimes(2);
  expect(bridge.open).not.toHaveBeenCalled();
});

it("recovers a failed directory refresh separately from disconnecting a computer", async () => {
  const { bridge } = fixture();
  const computers = await bridge.list();
  const list = vi
    .fn()
    .mockRejectedValueOnce(new Error("private details"))
    .mockResolvedValueOnce(computers.map((item) => ({ ...item, sessionOpen: true })))
    .mockResolvedValue(computers);
  bridge.list = list;
  bridge.close.mockRejectedValueOnce(new Error("private details"));
  await using screen = await render(<DesktopConveneComputers bridge={bridge} environments={[]} />);
  await expect
    .element(screen.getByText("Could not load your computers. Select Refresh to try again."))
    .toBeVisible();
  const refresh = screen.getByRole("button", { name: "Refresh" });
  await refresh.click();
  await screen.getByRole("button", { name: "Disconnect", exact: true }).first().click();
  await expect
    .element(screen.getByText("Home · Could not disconnect. Refresh to check the session."))
    .toBeVisible();
  expect(screen.getByText("private details").elements()).toHaveLength(0);
  await refresh.click();
  expect(screen.getByText(/Could not disconnect/).elements()).toHaveLength(0);
  expect(bridge.close).toHaveBeenCalledExactlyOnceWith("Home");
  expect(bridge.open).not.toHaveBeenCalled();
});

it("identifies the failed computer in Chinese and clears the message on recovery", async () => {
  const { bridge } = fixture();
  const computers = await bridge.list();
  bridge.open
    .mockResolvedValueOnce({ unavailableAt: "open" })
    .mockResolvedValueOnce({ unavailableAt: "activation" });
  await using screen = await render(<DesktopConveneComputers bridge={bridge} environments={[]} />, {
    locale: "zh",
  });
  const connect = screen.getByRole("button", { name: "连接", exact: true }).first();
  await connect.click();
  await expect.element(screen.getByText("Home · 无法建立会话，请稍后再连接。")).toBeVisible();
  await connect.click();
  await expect.element(screen.getByText("Home · 会话激活失败，请稍后再连接。")).toBeVisible();
  bridge.list = async () =>
    computers.map((item) => ({ ...item, sessionOpen: item.name === "Home" }));
  await screen.getByRole("button", { name: "刷新", exact: true }).click();
  expect(screen.getByText(/会话激活失败/).elements()).toHaveLength(0);
  expect(bridge.open).toHaveBeenCalledTimes(2);
});

it("confirms sign-out only when this account has open connections", async () => {
  const { bridge } = fixture();
  const computers = await bridge.list();
  bridge.list = async () =>
    computers.map((item) => ({ ...item, sessionOpen: item.name === "Home" }));
  await using screen = await render(<DesktopConveneComputers bridge={bridge} environments={[]} />);
  await expect.element(screen.getByText("Access other computers")).toBeVisible();
  const signOut = screen.getByRole("button", { name: "Sign out", exact: true });
  await signOut.click();
  await screen.getByRole("button", { name: "Cancel" }).click();
  expect(bridge.signOut).not.toHaveBeenCalled();
  expect(bridge.close).not.toHaveBeenCalled();
  await signOut.click();
  await screen.getByRole("button", { name: "Disconnect and sign out" }).click();
  expect(bridge.signOut).toHaveBeenCalledOnce();
  bridge.signIn.mockResolvedValue(await bridge.get());
  bridge.list = async () => computers;
  await screen.getByRole("button", { name: "Sign in with Convene" }).click();
  await signOut.click();
  expect(bridge.signOut).toHaveBeenCalledTimes(2);
});
