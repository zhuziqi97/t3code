import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import { getMessages } from "gt-react";
import type { CSSProperties } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render, stubGlobal, act } from "../../../test/render";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { Sidebar, SidebarProvider } from "../ui/sidebar";
import { SidebarChromeFooter } from "./SidebarChrome";
import { SidebarUpdatePill } from "./SidebarUpdatePill";
import type { UpdateEverythingRow } from "./updateEverything.logic";

import "~/index.css";

const mocks = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    version: 0,
    run: vi.fn(async () => {}),
    isElectron: true,
    update: null as DesktopUpdateState | null,
    hasUpdates: false,
    rows: [] as ReadonlyArray<UpdateEverythingRow>,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    notify: () => {
      mocks.version += 1;
      for (const listener of listeners) listener();
    },
  };
});
vi.mock("../../state/desktopUpdate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/desktopUpdate")>()),
  useDesktopUpdateState: (await import("react")).useSyncExternalStore.bind(
    null,
    mocks.subscribe,
    () => mocks.update,
  ),
}));
vi.mock("../../env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../env")>()),
  get isElectron() {
    return mocks.isElectron;
  },
}));
vi.mock("../../state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/environments")>()),
  usePullRequestsSupported: () => true,
  useIssuesSupported: () => true,
}));
vi.mock("./useUpdateEverything", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useUpdateEverything: () => {
      useSyncExternalStore(mocks.subscribe, () => mocks.version);
      return {
        hasUpdates: mocks.hasUpdates,
        summary: "Update everything",
        version: null,
        providerCount: 0,
        rows: mocks.rows,
        machines: [],
        restarts: [],
        run: mocks.run,
      };
    },
  };
});

const RELEASE_NOTES: DesktopUpdateState["releaseNotes"] = [
  { version: "0.0.50-nightly.2", items: ["Faster sidebar."], totalItems: 1 },
];

function nightlyUpdate(releaseNotes: DesktopUpdateState["releaseNotes"]): DesktopUpdateState {
  return {
    enabled: true,
    status: "available",
    channel: "nightly",
    currentVersion: "0.0.50-nightly.1",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: "0.0.50-nightly.2",
    downloadedVersion: null,
    releaseNotes,
    omittedReleaseCount: 0,
    downloadPercent: null,
    checkedAt: null,
    message: null,
    errorContext: null,
    canRetry: false,
  };
}

function setup(
  update: DesktopUpdateState | null,
  {
    isElectron = true,
    hasUpdates = false,
    rows = [],
  }: {
    isElectron?: boolean;
    hasUpdates?: boolean;
    rows?: ReadonlyArray<UpdateEverythingRow>;
  } = {},
) {
  mocks.run.mockClear();
  mocks.isElectron = isElectron;
  mocks.update = update;
  mocks.hasUpdates = hasUpdates;
  mocks.rows = rows;
}

function publish(update: DesktopUpdateState | null) {
  return act(() => {
    mocks.update = update;
    mocks.notify();
  });
}

const releaseNotes = () => document.querySelector('[aria-label="Update release notes"]');

describe("SidebarUpdatePill release notes", () => {
  it("closes when the release notes stop applying", async () => {
    setup(nightlyUpdate(RELEASE_NOTES));
    await using _screen = await render(<SidebarUpdatePill />);
    await userEvent.tab();
    await vi.waitFor(() => expect(releaseNotes()).not.toBeNull());

    await publish(nightlyUpdate([]));
    await vi.waitFor(() => expect(releaseNotes()).toBeNull());
  });

  it("opens when release notes arrive while the trigger has keyboard focus", async () => {
    setup(nightlyUpdate([]));
    await using _screen = await render(<SidebarUpdatePill />);
    await userEvent.tab();
    expect(releaseNotes()).toBeNull();

    await publish(
      nightlyUpdate([
        {
          version: "0.0.50-nightly.2",
          items: ["**One-time tasks.** Pick a date."],
          totalItems: 1,
          stats: "3 changes from 2 contributors",
          footer: "Plus 2 more bug fixes.",
        },
      ]),
    );
    await expect.element(page.getByText("One-time tasks.", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Plus 2 more bug fixes.")).toBeVisible();
  });
});

describe("SidebarUpdatePill update everything", () => {
  it("checks this app too when it has no update on offer", async () => {
    const upToDate: DesktopUpdateState = {
      ...nightlyUpdate([]),
      status: "up-to-date",
      availableVersion: null,
    };
    const checkForUpdate = vi.fn(async () => ({ checked: true, state: upToDate }));
    using _bridge = stubGlobal("desktopBridge", { checkForUpdate });
    setup(upToDate, { hasUpdates: true });
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));

    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(checkForUpdate).toHaveBeenCalledOnce();
  });

  it("avoids an empty 0-machine table and disables Update when only skipped machines remain", async () => {
    setup(null, {
      hasUpdates: true,
      rows: [
        {
          environmentId: null,
          label: "Remote box",
          app: null,
          skipped: "not connected",
          providers: [],
        },
      ],
    });
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));

    await expect.element(page.getByText("Nothing to update")).toBeVisible();
    await expect.element(page.getByText("1 skipped")).toBeVisible();
    await expect.element(page.getByText("Update 0 machines?")).not.toBeInTheDocument();
    await expect.element(page.getByRole("table")).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Update", exact: true })).toBeDisabled();
  });

  it("still surfaces the update button for remote or provider updates when desktop updates are disabled", async () => {
    const disabled: DesktopUpdateState = {
      ...nightlyUpdate([]),
      enabled: false,
      status: "disabled",
      availableVersion: null,
      message: "Automatic updates on Linux require the AppImage or the .deb package.",
    };
    const checkForUpdate = vi.fn(async () => ({ checked: false, state: disabled }));
    using _bridge = stubGlobal("desktopBridge", { checkForUpdate });
    setup(disabled, { isElectron: true, hasUpdates: true });
    await using screen = await render(<SidebarUpdatePill />);

    const button = screen.getByRole("button", { name: "Update everything" });
    await expect.element(button).toBeVisible();
    await userEvent.click(button);

    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(checkForUpdate).not.toHaveBeenCalled();
  });
});

function conveneUpdate(relation: "newer" | "different-build" = "newer"): DesktopUpdateState {
  const version = relation === "newer" ? "1.1.0" : "1.0.0";
  return {
    ...nightlyUpdate([]),
    currentVersion: "1.0.0",
    availableVersion: version,
    convene: {
      baseUrl: "https://platform.example",
      currentBuildId: "old",
      releaseBuildId: "new",
      releaseVersion: version,
      relation,
      downloadUrl: null,
      downloadsUrl: "https://platform.example/downloads/latest",
      helpUrl: null,
    },
  };
}

describe("Convene manual client updates", () => {
  it("keeps a same-version build available after closing and remounting the sidebar", async () => {
    const update = conveneUpdate("different-build");
    const downloadUpdate = vi.fn(async () => ({ accepted: true, completed: true, state: update }));
    using _bridge = stubGlobal("desktopBridge", { downloadUpdate });
    setup(update);
    await using screen = await render(<SidebarUpdatePill />);
    const open = () => userEvent.click(screen.getByRole("button", { name: /1\.0\.0/ }));
    await open();
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog.getByText("1.0.0 → 1.0.0")).toBeVisible();
    await expect.element(dialog.getByText("Different build · Manual install")).toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: "Update", exact: true }))
      .not.toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Close" }));
    await screen.rerender(null);
    await screen.rerender(<SidebarUpdatePill />);
    await open();
    await userEvent.click(dialog.getByRole("button", { name: "Go to download" }));
    expect(downloadUpdate).toHaveBeenCalledOnce();
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("keeps a provider-only batch available without a manual client offer", async () => {
    const downloadUpdate = vi.fn();
    using _bridge = stubGlobal("desktopBridge", { downloadUpdate });
    setup(
      { ...conveneUpdate(), status: "up-to-date", availableVersion: null },
      {
        hasUpdates: true,
        rows: [
          { environmentId: null, label: "Arch", app: null, providers: ["Claude"], skipped: null },
        ],
      },
    );
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog.getByText("Claude")).toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: "Go to download" }))
      .not.toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Update", exact: true }));
    expect(mocks.run).toHaveBeenCalledExactlyOnceWith({});
    expect(downloadUpdate).not.toHaveBeenCalled();
  });

  it("shows the known release through a failed check and updates only the provider in the batch", async () => {
    const update = conveneUpdate();
    const downloadUpdate = vi.fn();
    const installUpdate = vi.fn();
    using _bridge = stubGlobal("desktopBridge", { downloadUpdate, installUpdate });
    setup(
      { ...update, status: "error", errorContext: "check" },
      {
        hasUpdates: true,
        rows: [
          { environmentId: null, label: "Arch", app: null, providers: ["Claude"], skipped: null },
        ],
      },
    );
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));
    const row = page.getByRole("row").filter({ hasText: "Claude" });
    await expect.element(row.getByText("1.0.0 → 1.1.0")).toBeVisible();
    await expect.element(row.getByRole("button", { name: "Go to download" })).toBeEnabled();
    await publish({ ...update, status: "checking" });
    await expect.element(row.getByRole("button", { name: "Go to download" })).toBeDisabled();
    await publish(update);
    await expect.element(row.getByRole("button", { name: "Go to download" })).toBeEnabled();
    await userEvent.click(page.getByRole("button", { name: "Update", exact: true }));
    expect(mocks.run).toHaveBeenCalledExactlyOnceWith({});
    expect(downloadUpdate).not.toHaveBeenCalled();
    expect(installUpdate).not.toHaveBeenCalled();
  });

  it("requires explicit confirmation and binds expectedVersion to IPC for a staged Convene AppImage pilot update", async () => {
    const pilotAvailable: DesktopUpdateState = {
      ...conveneUpdate(),
      currentVersion: "0.1.18-2",
      availableVersion: "0.1.18-3",
      downloadedVersion: null,
      convene: {
        ...conveneUpdate().convene!,
        releaseVersion: "0.1.18-3",
        downloadUrl: "https://platform.example/downloads/file/versions/0.1.18-3/C3.AppImage",
        appImageDeltaPilot: true,
      },
    };
    const pilotDownloaded: DesktopUpdateState = {
      ...pilotAvailable,
      status: "downloaded",
      downloadedVersion: "0.1.18-3",
      downloadPercent: 100,
    };
    const pilotApplied: DesktopUpdateState = {
      ...pilotAvailable,
      status: "up-to-date",
      availableVersion: null,
      downloadedVersion: null,
      downloadPercent: null,
      message:
        "Update 0.1.18-3 has been applied to the AppImage. Quit and reopen C3 Code to finish updating.",
    };
    const downloadUpdate = vi.fn(async () => ({
      accepted: true,
      completed: true,
      state: pilotDownloaded,
    }));
    const installUpdate = vi.fn(async (_expectedVersion?: string) => ({
      accepted: true,
      completed: true,
      state: pilotApplied,
    }));
    using _bridge = stubGlobal("desktopBridge", {
      downloadUpdate,
      installUpdate,
      onUpdateState: () => () => undefined,
      getLocalEnvironmentBootstraps: () => [],
    });

    // 1) Before download: only triggers downloadUpdate, never installUpdate.
    setup(pilotAvailable);
    await using screen = await render(
      <>
        <SidebarUpdatePill />
        <ConfirmDialogHost />
      </>,
    );
    await userEvent.click(screen.getByRole("button", { name: /0\.1\.18-3/ }));
    const downloadDialog = page.getByRole("alertdialog");
    await userEvent.click(downloadDialog.getByRole("button", { name: "Go to download" }));
    expect(downloadUpdate).toHaveBeenCalledOnce();
    expect(installUpdate).not.toHaveBeenCalled();

    // 2) Staged download: cancelling confirmation does not invoke installUpdate, and copy states no auto-restart.
    await publish(pilotDownloaded);
    const installTrigger = screen.getByRole("button", { name: /replace the AppImage/ });
    await userEvent.click(installTrigger);
    const confirmDialog = page.getByRole("alertdialog");
    await expect
      .element(confirmDialog.getByText(/Replace the AppImage with update 0\.1\.18-3/))
      .toBeVisible();
    await expect.element(confirmDialog.getByText(/will not restart automatically/)).toBeVisible();
    await userEvent.click(confirmDialog.getByRole("button", { name: "Cancel" }));
    expect(installUpdate).not.toHaveBeenCalled();

    // 3) Version mismatch rejection from IPC does not retry or claim success.
    installUpdate.mockResolvedValueOnce({
      accepted: false,
      completed: false,
      state: {
        ...pilotAvailable,
        status: "available",
        availableVersion: "0.1.18-4",
        downloadedVersion: null,
      },
    });
    await userEvent.click(installTrigger);
    const mismatchConfirm = page.getByRole("alertdialog");
    await userEvent.click(mismatchConfirm.getByRole("button", { name: "Confirm" }));
    expect(installUpdate).toHaveBeenCalledExactlyOnceWith("0.1.18-3");

    // 4) Confirming passes exact expectedVersion to IPC, and post-install up-to-date state clears the install trigger.
    await userEvent.click(installTrigger);
    const confirmAgain = page.getByRole("alertdialog");
    await userEvent.click(confirmAgain.getByRole("button", { name: "Confirm" }));
    expect(installUpdate).toHaveBeenCalledTimes(2);
    expect(installUpdate).toHaveBeenLastCalledWith("0.1.18-3");
    expect(mocks.run).not.toHaveBeenCalled();

    await publish(pilotApplied);
    await expect
      .element(screen.getByRole("button", { name: /replace the AppImage/ }))
      .not.toBeInTheDocument();
  });

  it("never exposes in-app install for non-pilot Convene packages even if status is downloaded", async () => {
    const installUpdate = vi.fn();
    using _bridge = stubGlobal("desktopBridge", {
      installUpdate,
      onUpdateState: () => () => undefined,
    });
    setup({
      ...conveneUpdate(),
      status: "downloaded",
      downloadedVersion: "1.1.0",
    });
    await using screen = await render(
      <>
        <SidebarUpdatePill />
        <ConfirmDialogHost />
      </>,
    );
    await userEvent.click(screen.getByRole("button", { name: /1\.1\.0/ }));
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog.getByRole("button", { name: "Confirm" })).not.toBeInTheDocument();
    expect(installUpdate).not.toHaveBeenCalled();
  });
});

describe("SidebarUpdatePill install", () => {
  it("moves the release notes into the install dialog when a screen reader opens it", async () => {
    using _bridge = stubGlobal("desktopBridge", { getLocalEnvironmentBootstraps: () => [] });
    setup({
      ...nightlyUpdate([
        { version: "0.0.50-nightly.2", items: ["Faster sidebar scrolling."], totalItems: 1 },
      ]),
      status: "downloaded",
      downloadedVersion: "0.0.50-nightly.2",
    });
    await using screen = await render(
      <>
        <SidebarUpdatePill />
        <ConfirmDialogHost />
      </>,
    );
    // Already loaded in the running app, where the dialog takes focus right after the press.
    await getMessages();
    await userEvent.tab();
    await expect.element(page.getByText("Faster sidebar scrolling.")).toBeVisible();

    // Screen readers turn Enter into a whole pointer press. Base UI ignores focus moves until its
    // 0 ms pointerdown timer fires, and in the app the dialog takes focus before that.
    const setTimeout = window.setTimeout;
    using _timers = vi
      .spyOn(window, "setTimeout")
      .mockImplementation(((run: () => void, ms?: number) =>
        setTimeout(run, ms || 250)) as typeof window.setTimeout);
    const button = screen.getByRole("button", { name: /restart and install/ }).element();
    button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
    button.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, detail: 1 }));
    button.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, detail: 1 }));
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));

    await expect.element(page.getByRole("button", { name: "Confirm" })).toHaveFocus();
    const notes = page.getByText("Faster sidebar scrolling.");
    await expect
      .element(
        page
          .getByRole("region", { name: "Update release notes" })
          .getByText("Faster sidebar scrolling."),
      )
      .toBeVisible();
    await expect.element(notes).toHaveLength(1);
  });
});

describe("SidebarChromeFooter at the narrowest sidebar", () => {
  it.each([
    ["one update button", "up-to-date", 5],
    ["the manual update notice and Update everything", "manual", 6],
  ] as const)("keeps every button inside with %s", async (_, status, count) => {
    await page.viewport(1280, 800);
    setup({ ...nightlyUpdate([]), status }, { hasUpdates: true });
    await using screen = await render(
      <SidebarProvider style={{ "--sidebar-width": "13rem" } as CSSProperties}>
        <Sidebar>
          <SidebarChromeFooter isElectron />
        </Sidebar>
      </SidebarProvider>,
    );
    const last = screen.getByRole("button", { name: "Update everything" });
    await expect.element(last).toBeVisible();
    const footer = last.element().closest('[data-sidebar="footer"]')!;
    expect(footer.querySelector('[aria-label="Wrapped 2026"]')).toBeNull();
    expect(footer.querySelectorAll("button")).toHaveLength(count);
    expect(last.element().getBoundingClientRect().right).toBeLessThanOrEqual(
      footer.getBoundingClientRect().right,
    );
  });
});
