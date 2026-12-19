import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { EnvironmentReconnectActions } from "./useSystemComposerBanners";

it("keeps the retry control mounted and rightmost as disconnect appears", async () => {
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
      phase="connecting"
      disconnectAction={<button type="button">Disconnect</button>}
      onRetry={onRetry}
    />,
  );
  await expect.element(retry).toBeDisabled();
  expect(screen.getByRole("button").elements()).toEqual([
    screen.getByRole("button", { name: "Disconnect" }).element(),
    control,
  ]);

  await screen.rerender(
    <EnvironmentReconnectActions phase="error" disconnectAction={null} onRetry={onRetry} />,
  );
  const reconnect = screen.getByRole("button", { name: "Reconnect", exact: true });
  await expect.element(reconnect).toBeEnabled();
  expect(screen.getByRole("button").elements()).toEqual([control]);
});
