import { RegistryContext } from "@effect/atom-react";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { revokedDesktopEnvironments } from "../../state/convene";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { UnreachableEnvironmentState } from "../ThreadRouteView";
import { type DesktopBridge } from "@t3tools/contracts/ipc";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { DesktopConveneComputers } from "./DesktopConveneComputers";

function fixture() {
  let revoke: ((id: string) => void) | undefined;
  const account = {
    deviceId: "a",
    username: "Owner",
    displayName: null,
    base: "https://qa.invalid",
  };
  const bridge = {
    get: vi.fn<NonNullable<DesktopBridge["conveneAccount"]>["get"]>().mockResolvedValue(account),
    list: async () =>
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
    signOut: vi.fn(),
    close: vi.fn(),
    open: vi.fn(),
    onRevoked: (listener: (id: string) => void) => {
      revoke = listener;
      return () => {
        revoke = undefined;
      };
    },
  } satisfies NonNullable<DesktopBridge["conveneAccount"]>;
  return { bridge, revoke: () => revoke?.("a") };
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
});

it("keeps other computers after denial or a temporary failure without replaying open", async () => {
  const { bridge } = fixture();
  bridge.open.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("503"));
  await using screen = await render(<DesktopConveneComputers bridge={bridge} environments={[]} />);
  const connect = screen.getByRole("button", { name: "Connect", exact: true }).first();
  await connect.click();
  await expect.element(screen.getByText("Access to this computer was denied.")).toBeVisible();
  await connect.click();
  await expect
    .element(screen.getByText("Could not complete this Convene action. Try again."))
    .toBeVisible();
  expect(bridge.open).toHaveBeenCalledTimes(2);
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
