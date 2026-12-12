import "~/index.css";

import type { ClientSettings } from "@t3tools/contracts/settings";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

vi.mock("~/hooks/useSettings", async () => {
  const { DEFAULT_CLIENT_SETTINGS } = await import("@t3tools/contracts/settings");
  return {
    useEnvironmentIdentificationMode: () => "none",
    useClientSettings: (select: (settings: ClientSettings) => unknown) =>
      select(DEFAULT_CLIENT_SETTINGS),
  };
});
vi.mock("../SidebarStageBackdrop", () => ({
  StageBackdropButtonArt: () => null,
  useSidebarStageBackdropVariant: () => null,
}));

import { act, fakeTimers, render } from "../../../test/render";
import { CollapsedComposerStopAction, ComposerPrimaryActions } from "./ComposerPrimaryActions";

function actionProps(
  overrides: Partial<React.ComponentProps<typeof ComposerPrimaryActions>> = {},
): React.ComponentProps<typeof ComposerPrimaryActions> {
  return {
    compact: false,
    canOperateThread: true,
    pendingAction: null,
    isRunning: false,
    canInterrupt: false,
    isSendBusy: false,
    sendDisabledReason: null,

    isEnvironmentUnavailable: false,
    isPreparingWorktree: false,
    hasSendableContent: false,
    onPreviousPendingQuestion: () => {},
    onInterrupt: () => {},
    ...overrides,
  };
}

describe.each([true, false])("composer collapsed=%s", (collapsed) => {
  const layout = collapsed ? "collapsed" : "expanded";

  it.each(["running", "preparing"])(
    `${layout}: interrupts an empty %s turn without expanding or submitting`,
    async (phase) => {
      const onInterrupt = vi.fn();
      const onExpand = vi.fn();
      const onSubmit = vi.fn();
      const props = actionProps({
        compact: collapsed,
        isRunning: phase === "running",
        isPreparingWorktree: phase === "preparing",
        canInterrupt: true,
        // Sending is blocked during preparation; stopping must remain available.
        isSendBusy: phase === "preparing",

        sendDisabledReason: phase === "preparing" ? "Preparing worktree" : null,
        preserveComposerFocusOnPointerDown: true,
        onInterrupt,
        ...(collapsed ? { onExpandForCompaction: onExpand } : {}),
      });
      await using screen = await render(
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit();
          }}
        >
          <input aria-label="Draft" />
          <ComposerPrimaryActions {...props} />
        </form>,
      );
      const input = screen.getByRole("textbox", { name: "Draft" });
      await userEvent.click(input);
      const stop = screen.getByRole("button", { name: "Stop generation", exact: true });
      await expect.element(stop).toBeEnabled();
      expect(stop.element().querySelector("svg rect")).not.toBeNull();
      await userEvent.click(stop);
      expect(onInterrupt).toHaveBeenCalledOnce();
      expect(onSubmit).not.toHaveBeenCalled();
      expect(onExpand).not.toHaveBeenCalled();
      await expect.element(input).toHaveFocus();
    },
  );

  it.each([
    { followUpBehavior: "steer", editing: false, label: "Steer message" },
    { followUpBehavior: "queue", editing: false, label: "Queue message" },
    { followUpBehavior: "queue", editing: true, label: "Update queued message" },
  ] as const)(
    `${layout}: keeps $label for a running draft`,
    async ({ followUpBehavior, editing, label }) => {
      const onInterrupt = vi.fn();
      const onSubmit = vi.fn();
      const props = actionProps({
        compact: collapsed,
        isRunning: true,
        canInterrupt: true,
        hasSendableContent: true,
        followUpBehavior,
        isEditingQueuedMessage: editing,
        onInterrupt,
        ...(collapsed ? { onExpandForCompaction: () => {} } : {}),
      });
      await using screen = await render(
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit();
          }}
        >
          <ComposerPrimaryActions {...props} />
        </form>,
      );
      const send = screen.getByRole("button", { name: label, exact: true });
      await expect.element(send).toBeEnabled();
      expect(send.element().querySelector("svg rect")).toBeNull();
      await userEvent.click(send);
      expect(onSubmit).toHaveBeenCalledOnce();
      expect(onInterrupt).not.toHaveBeenCalled();
    },
  );

  it(`${layout}: switches from stop to resume and back to preparation`, async () => {
    const onInterrupt = vi.fn();
    const onResume = vi.fn();
    const props = actionProps({
      compact: collapsed,
      canInterrupt: true,
      onInterrupt,
      onResume,
      ...(collapsed ? { onExpandForCompaction: () => {} } : {}),
    });
    await using screen = await render(<ComposerPrimaryActions {...props} />);
    using _timers = fakeTimers();
    const stop = screen.getByRole("button", { name: "Stop generation", exact: true });
    await act(() => (stop.element() as HTMLButtonElement).click());
    expect(onInterrupt).toHaveBeenCalledOnce();
    await screen.rerender(<ComposerPrimaryActions {...props} canInterrupt={false} canResume />);
    const resume = screen.getByRole("button", { name: "Resume thread", exact: true });
    await expect.element(resume).toBeEnabled();
    await act(() => (resume.element() as HTMLButtonElement).click());
    expect(onResume).not.toHaveBeenCalled();

    await act(() => vi.advanceTimersByTimeAsync(500));
    await act(() => (resume.element() as HTMLButtonElement).click());
    expect(onResume).toHaveBeenCalledOnce();
    await screen.rerender(<ComposerPrimaryActions {...props} isPreparingWorktree isSendBusy />);
    await expect
      .element(screen.getByRole("button", { name: "Stop generation", exact: true }))
      .toBeEnabled();
  });

  it(`${layout}: does not stop while editing an empty queued message and respects operation permission`, async () => {
    const props = actionProps({
      compact: collapsed,
      isRunning: true,
      canInterrupt: true,
      isEditingQueuedMessage: true,
      ...(collapsed ? { onExpandForCompaction: () => {} } : {}),
    });
    await using screen = await render(<ComposerPrimaryActions {...props} />);
    await expect
      .element(screen.getByRole("button", { name: "Update queued message", exact: true }))
      .toBeDisabled();
    await screen.rerender(
      <ComposerPrimaryActions {...props} isEditingQueuedMessage={false} canOperateThread={false} />,
    );
    await expect
      .element(screen.getByRole("button", { name: "Stop generation", exact: true }))
      .toBeDisabled();
  });
});

it("can keep the full history without dispatching the draft", async () => {
  const onKeepHistory = vi.fn();
  const onSubmit = vi.fn();
  const props = actionProps({
    compact: true,
    hasSendableContent: true,
    compactBeforeSendTokens: 12_000,
    onToggleKeepFullHistory: onKeepHistory,
  });
  await using screen = await render(
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <ComposerPrimaryActions {...props} />
    </form>,
  );
  await userEvent.click(
    screen.getByRole("button", { name: /Compact .* tokens of history before sending/ }),
  );
  expect(onKeepHistory).toHaveBeenCalledOnce();
  expect(onSubmit).not.toHaveBeenCalled();
  await screen.rerender(
    <ComposerPrimaryActions {...props} isRunning={false} canInterrupt={false} canResume />,
  );
  await act(() =>
    (screen.getByRole("button", { name: "Resume thread" }).element() as HTMLButtonElement).click(),
  );
  expect(props.onInterrupt).toHaveBeenCalledTimes(2);
  expect(props.onResume).not.toHaveBeenCalled();
});

it("keeps a pending stop when the run id clears and resets it for a different run", async () => {
  const props = actionProps({
    compact: true,
    isRunning: true,
    canInterrupt: true,
    onInterrupt: vi.fn(),
  });
  await using screen = await render(<ComposerPrimaryActions {...props} runId="first" />);
  await act(() =>
    (
      screen.getByRole("button", { name: "Stop generation" }).element() as HTMLButtonElement
    ).click(),
  );
  await screen.rerender(<ComposerPrimaryActions {...props} runId={null} />);
  expect(screen.getByRole("button", { name: "Stopping", exact: true }).element()).toBeDisabled();
  await screen.rerender(<ComposerPrimaryActions {...props} runId="second" />);
  expect(screen.getByRole("button", { name: "Stop generation" }).element()).toBeEnabled();
});

it("swaps the collapsed composer's send button for Stop while a turn can be stopped", async () => {
  const onInterrupt = vi.fn();
  const onSend = vi.fn();
  const collapsed = (overrides: { canInterrupt?: boolean; hasSendableContent?: boolean } = {}) => (
    <CollapsedComposerStopAction
      canOperateThread
      canInterrupt={overrides.canInterrupt ?? true}
      runId="run"
      hasSendableContent={overrides.hasSendableContent ?? false}
      isEditingQueuedMessage={false}
      onInterrupt={onInterrupt}
    >
      <button type="button" onClick={onSend}>
        Send message
      </button>
    </CollapsedComposerStopAction>
  );
  await using screen = await render(collapsed({ hasSendableContent: true }));
  await expect.element(screen.getByRole("button", { name: "Send message" })).toBeVisible();
  await screen.rerender(collapsed());
  using _timers = fakeTimers();
  await act(() =>
    (
      screen.getByRole("button", { name: "Stop generation" }).element() as HTMLButtonElement
    ).click(),
  );
  expect(onInterrupt).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Stopping", exact: true }).element()).toBeDisabled();
  await screen.rerender(collapsed({ canInterrupt: false }));
  const send = screen.getByRole("button", { name: "Send message" }).element() as HTMLButtonElement;
  await act(() => send.click());
  await act(() => vi.advanceTimersByTime(499));
  await act(() => send.click());
  expect(onSend).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTime(1));
  await act(() => send.click());
  expect(onSend).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Send message" }).element()).toBe(send);
});
