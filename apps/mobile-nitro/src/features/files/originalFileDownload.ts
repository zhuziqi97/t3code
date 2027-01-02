import { writeOriginalFileResponse } from "@t3tools/client-runtime/file-preview";
import type { AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { fileBasename } from "@t3tools/shared/path";
import { msg } from "gt-i18n";
import { type ComponentProps, useEffect, useRef, useState } from "react";

import { m, type MessageResolver, useMessages } from "../../i18n/messages.ts";
import { platformFetch } from "../../platform/globals.ts";
import { randomUUID, t3Platform, toArrayBuffer } from "../../platform/native.ts";
import { refreshAssetUrl } from "../../state/assets.ts";
import type { NavigationBar } from "../../ui/NavigationBar.tsx";
import { alert, saveFile } from "../../ui/uikit.ts";

type OriginalFile = {
  readonly name: string;
} & (
  | { readonly localPath: string }
  | { readonly environmentId: EnvironmentId; readonly resource: AssetResource }
);

type DownloadProgress = number | "downloading" | "saving";

export function originalAsset(
  environmentId: EnvironmentId,
  name: string,
  resource: AssetResource,
): OriginalFile | null {
  switch (resource._tag) {
    case "workspace-file":
      return {
        environmentId,
        name: fileBasename(resource.path),
        resource: { ...resource, _tag: "media-file", disposition: "attachment" },
      };
    case "attachment":
      return {
        environmentId,
        name: resource.fileName ?? name,
        resource: { ...resource, disposition: "attachment" },
      };
    case "media-file":
    case "draft-workspace-file":
      return {
        environmentId,
        name: fileBasename(resource.path),
        resource: { ...resource, disposition: "attachment" },
      };
    default:
      return null;
  }
}

export function originalDownloadLabel(
  progress: DownloadProgress,
  resolve: MessageResolver,
): string {
  if (progress === "saving") return resolve(msg("Saving…"));
  if (progress === "downloading") return resolve(msg("Downloading…"));
  return resolve(msg`Downloading ${{ percent: progress }}%`);
}

export async function downloadOriginalFile(
  file: OriginalFile,
  signal: AbortSignal,
  onProgress: (value: DownloadProgress) => void,
): Promise<void> {
  const platform = t3Platform();
  const directory = `original-downloads/${randomUUID()}`;
  const base = file.name.split("/").at(-1);
  const path = `${directory}/${base && base !== "." && base !== ".." ? base : "file"}`;
  try {
    let fileUrl: string;
    if ("localPath" in file) {
      fileUrl = await platform.copyCacheFile(file.localPath, path);
    } else {
      const url = await refreshAssetUrl(file.environmentId, file.resource, signal);
      if (signal.aborted) return;
      if (!url) throw new Error("No file URL");
      const response = await platformFetch(url, { signal });
      onProgress("downloading");
      fileUrl = await writeOriginalFileResponse(
        response,
        signal,
        (chunk) => platform.appendCacheFileBytes(path, toArrayBuffer(chunk)),
        (written, total) => {
          if (!signal.aborted && total !== undefined)
            onProgress(Math.floor((100 * written) / total));
        },
      );
    }
    if (signal.aborted) return;
    onProgress("saving");
    await saveFile(fileUrl);
  } catch {
    if (!signal.aborted) alert(m(msg("Could not save file")), m(msg("Try again")));
  } finally {
    await platform.removeCacheFiles(directory).catch(() => undefined);
  }
}

type DownloadAction = NonNullable<ComponentProps<typeof NavigationBar>["actions"]>;
export type DownloadButton = { readonly label: string; readonly onPress: () => void };

export function useOriginalFileDownload(
  file: OriginalFile | null,
  subtitle?: string,
  additionalActions?: DownloadAction,
): {
  readonly actions?: DownloadAction;
  readonly subtitle?: string;
  readonly button?: DownloadButton;
} {
  const m = useMessages();
  const pending = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<DownloadProgress | null>(null);
  useEffect(
    () => () => {
      pending.current?.abort();
      pending.current = null;
    },
    [],
  );
  const start = async () => {
    if (pending.current) {
      if (progress !== "saving") pending.current.abort();
      return;
    }
    if (!file) return;
    const controller = new AbortController();
    pending.current = controller;
    const update = (value: DownloadProgress) => {
      if (!controller.signal.aborted) setProgress(value);
    };
    update("downloading");
    await downloadOriginalFile(file, controller.signal, update);
    if (pending.current === controller) {
      pending.current = null;
      setProgress(null);
    }
  };
  const items = additionalActions?.items ?? [];
  const label =
    (file !== null || progress !== null) && progress !== "saving"
      ? progress === null
        ? m(msg("Download file"))
        : m(msg("Cancel download"))
      : undefined;
  const actions =
    label !== undefined || items.length > 0
      ? {
          items:
            label !== undefined
              ? [
                  ...items,
                  {
                    id: "original-download",
                    title: label,
                    systemImage: progress === null ? "tray.and.arrow.down" : "xmark.circle",
                  },
                ]
              : items,
          onSelect: (id: string) => {
            if (id === "original-download") void start();
            else additionalActions?.onSelect(id);
          },
        }
      : undefined;
  return {
    actions,
    subtitle: progress === null ? subtitle : originalDownloadLabel(progress, m),
    button: label === undefined ? undefined : { label, onPress: () => void start() },
  };
}
