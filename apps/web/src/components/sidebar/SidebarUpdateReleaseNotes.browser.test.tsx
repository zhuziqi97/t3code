import "~/index.css";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import type { DesktopUpdateState } from "@t3tools/contracts/ipc";

import { changeLanguage } from "../../../test/changeLanguage";
import { act, render } from "../../../test/render";
import { SidebarUpdateReleaseNotes } from "./SidebarUpdateReleaseNotes";

const testState = vi.hoisted(() => ({ addToast: vi.fn() }));
vi.mock("../ui/toast", async (original) => ({
  ...(await original<typeof import("../ui/toast")>()),
  toastManager: { add: testState.addToast },
}));

const PLATFORM = "https://platform.example/prefix";
const HELP_URL = `${PLATFORM}/help/t3code`;
const baseState: DesktopUpdateState = {
  enabled: true,
  status: "available",
  channel: "latest",
  currentVersion: "0.1.15-3",
  hostArch: "x64",
  appArch: "x64",
  runningUnderArm64Translation: false,
  availableVersion: "0.1.16-1",
  downloadedVersion: null,
  releaseNotes: [
    { version: "0.1.16-1", items: ["Raw change 中文原文"], totalItems: 1 },
    { version: "0.1.15-3", items: ["Previous change"], totalItems: 2 },
  ],
  omittedReleaseCount: 2,
  downloadPercent: null,
  checkedAt: null,
  message: null,
  errorContext: null,
  canRetry: false,
};
const conveneState: DesktopUpdateState = {
  ...baseState,
  convene: {
    baseUrl: PLATFORM,
    currentBuildId: "installed",
    releaseVersion: "0.1.16-1",
    releaseBuildId: "candidate",
    relation: "newer",
    downloadUrl: null,
    downloadsUrl: `${PLATFORM}/downloads/latest`,
    helpUrl: HELP_URL,
  },
};

describe("SidebarUpdateReleaseNotes", () => {
  it("preserves Convene destinations and focus when changing language", async () => {
    const openExternal = vi.fn().mockResolvedValue(true);
    await using language = new AsyncDisposableStack();
    language.defer(() => changeLanguage("en"));
    await changeLanguage("en");
    await using screen = await render(
      <SidebarUpdateReleaseNotes shell={{ openExternal }} state={conveneState} />,
    );
    const links = screen.getByRole("link").all();
    const destinations = [HELP_URL, HELP_URL, `${PLATFORM}/downloads/versions`];
    expect(links.map((link) => link.element().getAttribute("href"))).toEqual(destinations);
    const focused = links[1]!.element() as HTMLAnchorElement;
    const before = focused.textContent;
    focused.focus();

    await act(() => changeLanguage("zh"));

    expect(focused.textContent).not.toBe(before);
    await expect.element(screen.getByText("Raw change 中文原文")).toBeVisible();
    expect(document.activeElement).toBe(focused);
    expect(openExternal).not.toHaveBeenCalled();
    await act(async () => focused.click());
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(HELP_URL);
    await screen.getByRole("link").all()[2]!.click();
    expect(openExternal).toHaveBeenLastCalledWith(`${PLATFORM}/downloads/versions`);
  });

  it("uses no release link when the Convene help and history destinations are absent", async () => {
    await using screen = await render(
      <SidebarUpdateReleaseNotes
        shell={undefined}
        state={{
          ...conveneState,
          convene: { ...conveneState.convene!, baseUrl: null, helpUrl: null },
        }}
      />,
    );
    await expect.element(screen.getByText("Raw change 中文原文")).toBeVisible();
    expect(screen.getByRole("link").all()).toHaveLength(0);
  });

  it("reports a failed Convene link in the current language", async () => {
    const openExternal = vi.fn().mockResolvedValue(false);
    testState.addToast.mockReset();
    await using language = new AsyncDisposableStack();
    language.defer(() => changeLanguage("en"));
    await changeLanguage("zh");
    await using screen = await render(
      <SidebarUpdateReleaseNotes shell={{ openExternal }} state={conveneState} />,
    );
    await screen.getByRole("link").all()[0]!.click();
    await vi.waitFor(() => expect(testState.addToast).toHaveBeenCalledOnce());
    const toast = testState.addToast.mock.calls[0]![0] as { title: ReactNode };
    await screen.rerender(<>{toast.title}</>);
    await expect.element(screen.getByText("无法打开发布说明")).toBeVisible();
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(HELP_URL);
  });
});
