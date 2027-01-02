import { Platform } from "nitro-ui-core";
import type { StackNavigationProp } from "nitro-ui-navigation";
import type { View } from "nitro-ui-renderer/hybrids";

import { m } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { watchAssetUrlState } from "../../state/assets.ts";
import {
  presentImageViewer,
  updateImageViewer,
  updateImageViewerDownload,
} from "../../ui/uikit.ts";
import {
  downloadOriginalFile,
  originalAsset,
  originalDownloadLabel,
} from "./originalFileDownload.ts";

type ImagePreviewParams = DetailRoutes["ImagePreview"];

let presentation = 0;

/**
 * Opens images full screen. iOS presents apps/mobile's native gallery, which grows out of
 * `sources[i]` (the thumbnail each page was tapped from, when known); Android pushes ImagePreview.
 */
export function openImagePreview(
  navigation: StackNavigationProp<DetailRoutes>,
  params: ImagePreviewParams,
  sources: ReadonlyArray<View | null | undefined> = [],
): void {
  if (Platform.OS !== "ios") {
    navigation.push("ImagePreview", params);
    return;
  }
  const items =
    "items" in params
      ? params.items
      : "url" in params
        ? [{ title: params.title, url: params.url }]
        : [{ title: params.title, resource: params.resource }];
  if (items.length === 0) return;
  const selectedIndex = "items" in params ? (params.initialIndex ?? 0) : 0;
  const token = ++presentation;
  const stops: Array<() => void> = [];
  const originals = items.map((item) =>
    "resource" in item ? originalAsset(params.environmentId, item.title, item.resource) : null,
  );
  let transfer: AbortController | undefined;
  let saving = false;
  const startDownload = (index: number) => {
    if (presentation !== token || saving) return;
    if (transfer) {
      transfer.abort();
      return;
    }
    const file = originals[index];
    if (!file) return;
    const controller = new AbortController();
    transfer = controller;
    let shown = originalDownloadLabel("downloading", m);
    updateImageViewerDownload(shown, true);
    void downloadOriginalFile(file, controller.signal, (progress) => {
      if (controller.signal.aborted || presentation !== token) return;
      saving = progress === "saving";
      const label = originalDownloadLabel(progress, m);
      if (label !== shown) {
        shown = label;
        updateImageViewerDownload(label, !saving);
      }
    }).finally(() => {
      transfer = undefined;
      saving = false;
      if (presentation === token) updateImageViewerDownload("", false);
    });
  };
  presentImageViewer(
    items.map((item, index) => {
      const source = sources[index] ?? undefined;
      return {
        url: "url" in item ? item.url : "",
        title: item.title,
        canDownload: originals[index] !== null,
        ...(source === undefined ? {} : { source }),
      };
    }),
    Math.max(0, Math.min(items.length - 1, selectedIndex)),
    () => {
      transfer?.abort();
      for (const stop of stops) stop();
      if (presentation === token) presentation++;
    },
    startDownload,
  );
  // Subscribed after presenting, so no update reaches the viewer this one replaces. Watching the
  // shared URL, not refreshing it, keeps the tapped thumbnails drawn; the native page takes the
  // first URL, and a newly minted one after its download fails.
  items.forEach((item, index) => {
    if (!("resource" in item)) return;
    stops.push(
      watchAssetUrlState(params.environmentId, item.resource, (state) => {
        if (presentation !== token || state._tag === "Loading") return;
        // A cached URL can outlive its signature; the refresh after mount brings a live one.
        if (state._tag === "Success" && state.expiresAt <= Date.now()) return;
        updateImageViewer(index, state._tag === "Success" ? state.url : "");
      }),
    );
  });
}
