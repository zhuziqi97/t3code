import { acquireBrowserSurfaceActivity } from "./browserSurfaceStore";
import {
  DESKTOP_PREVIEW_ACTIVITY_TRIGGER,
  type DesktopPreviewActivityHandler,
} from "@t3tools/contracts/ipc";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { acquireBrowserSurface, useBrowserSurfaceStore } from "./browserSurfaceStore";

describe("browserSurfaceStore", () => {
  beforeEach(() => {
    useBrowserSurfaceStore.setState({ activityByTabId: {}, byTabId: {} });
  });

  it("ignores updates and releases from a stale surface lease", () => {
    const tabId = "leased-browser-surface";
    const staleRect = { x: 0, y: 0, width: 500, height: 700 };
    const liveRect = { x: 10, y: 20, width: 900, height: 640 };
    const staleLease = acquireBrowserSurface(tabId);
    staleLease.present(staleRect, true);

    const liveLease = acquireBrowserSurface(tabId);
    liveLease.present(liveRect, true);
    expect(staleLease.present(staleRect, true)).toBe(false);
    staleLease.release();

    expect(useBrowserSurfaceStore.getState().byTabId[tabId]).toMatchObject({
      rect: liveRect,
      visible: true,
    });
  });
});

it("releases only desktop automation activity while local capture still owns the surface", () => {
  const handler = Reflect.get(
    globalThis,
    DESKTOP_PREVIEW_ACTIVITY_TRIGGER,
  ) as DesktopPreviewActivityHandler;
  const tabId = "automation-browser";
  const releaseLocal = acquireBrowserSurfaceActivity(tabId);
  handler(tabId, true);
  handler(tabId, true);
  expect(useBrowserSurfaceStore.getState().activityByTabId[tabId]).toBe(2);
  handler(tabId, false);
  handler(tabId, false);
  expect(useBrowserSurfaceStore.getState().activityByTabId[tabId]).toBe(1);
  releaseLocal();
  expect(useBrowserSurfaceStore.getState().activityByTabId[tabId]).toBeUndefined();
});
