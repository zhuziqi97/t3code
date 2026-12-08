import { useEffect } from "react";
import { fakeTimers } from "../../test/render";
import "~/index.css";
import { act, render as renderTestUi } from "../../test/render";

import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useParams: () => ({}),
}));

import { changeLanguage } from "../../test/changeLanguage";
import { AppAtomRegistryProvider } from "../rpc/atomRegistry";
import { acknowledgeRpcRequest, trackRpcRequestSent } from "../rpc/requestLatencyState";
import { startSlowRpcRequestToasts } from "./SlowRpcRequestToastCoordinator";
import { ToastProvider, toastManager } from "./ui/toast";

function SlowRpcRequestToastCoordinator() {
  useEffect(startSlowRpcRequestToasts, []);
  return null;
}

describe("slow-request notifications", () => {
  it("retranslates one expanded notification, keeps raw request labels and closes after acknowledgement", async () => {
    await using _lifecycle = await setupLifecycle();

    using _timers = fakeTimers();
    acknowledgeRpcRequest("first");
    acknowledgeRpcRequest("second");
    const add = vi.spyOn(toastManager, "add");
    const close = vi.spyOn(toastManager, "close");
    const container = document.createElement("div");
    document.body.append(container);
    const root = renderStack.use(await renderTestUi(null, { container: container, router: false }));
    try {
      await act(async () => {
        await changeLanguage("en");
        await root.rerender(
          <AppAtomRegistryProvider>
            <ToastProvider>
              <SlowRpcRequestToastCoordinator />
            </ToastProvider>
          </AppAtomRegistryProvider>,
        );
      });
      await act(async () => {
        trackRpcRequestSent("first", "git.status", "git.status · 原始环境");
        trackRpcRequestSent("second", "server.getConfig", "server.getConfig · Raw host 原文");
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(document.body.textContent).toContain("2 requests waiting longer than 15s.");
      const disclosure = document.querySelector<HTMLElement>(
        '[role="button"][aria-expanded="false"]',
      )!;
      expect(disclosure).not.toBeNull();
      await act(() => disclosure.click());
      expect(disclosure.getAttribute("aria-expanded")).toBe("true");
      expect(document.body.textContent).toContain("git.status · 原始环境");
      expect(document.body.textContent).toContain("Started ");
      await act(async () => {
        await changeLanguage("zh");
      });
      expect(document.body.textContent).toContain("部分请求响应较慢");
      expect(document.body.textContent).toContain("2 个请求等待超过 15 秒。");
      expect(document.body.textContent).toContain("开始于");
      expect(disclosure.getAttribute("aria-label")).toBe("隐藏请求");
      expect(disclosure.getAttribute("aria-expanded")).toBe("true");
      expect(document.querySelector('[role="button"][aria-expanded="true"]')).toBe(disclosure);
      expect(document.body.textContent).toContain("server.getConfig · Raw host 原文");
      await act(() => acknowledgeRpcRequest("first"));
      expect(document.body.textContent).toContain("1 个请求等待超过 15 秒。");
      expect(document.body.textContent).not.toContain("git.status · 原始环境");
      await act(async () => {
        await changeLanguage("en");
      });
      expect(document.body.textContent).toContain("1 request waiting longer than 15s.");
      expect(disclosure.getAttribute("aria-label")).toBe("Hide requests");
      expect(add).toHaveBeenCalledTimes(1);
      await act(() => acknowledgeRpcRequest("second"));
      expect(close).toHaveBeenCalledExactlyOnceWith(add.mock.results[0]!.value);
    } finally {
      await act(async () => {
        await root.unmount();
        acknowledgeRpcRequest("first");
        acknowledgeRpcRequest("second");
        await changeLanguage("en");
      });
      container.remove();
      vi.restoreAllMocks();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

let renderStack: AsyncDisposableStack;
async function setupLifecycle() {
  await using stack = new AsyncDisposableStack();
  renderStack = stack;
  stack.defer(async () => {});

  renderStack = stack.move();
  return renderStack;
}
