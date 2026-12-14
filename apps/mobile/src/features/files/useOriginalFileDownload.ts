import type { AssetResource, EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";

import type { AppBarAction } from "../../components/ui/AppBar";
import * as Dialog from "../../components/ui/Dialog";
import { saveOriginalFile } from "../../lib/attachmentDownload";
import { conveneAssetHeaders } from "../../lib/conveneAssetHeaders";
import { isConveneMobileBuild } from "../../lib/mobileBranding";
import { refreshAssetUrl } from "../../state/assets";

export function useOriginalFileDownload(input: {
  environmentId: EnvironmentId | null;
  resource: AssetResource | null;
  localUri?: string | null;
  name: string;
  mimeType?: string;
}) {
  const gt = useGT();
  const pending = useRef<{ key: string; controller: AbortController } | null>(null);
  const [percent, setPercent] = useState<number | null>(null);
  const { environmentId, resource, localUri, name } = input;
  const key = JSON.stringify([environmentId, resource, localUri]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Stop the native transfer when leaving or selecting a different file in the inspector.
  useEffect(
    () => () => {
      if (pending.current?.key === key) pending.current.controller.abort();
    },
    [key],
  );

  const start = async () => {
    if (pending.current) {
      pending.current.controller.abort();
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = { key, controller };
    setPercent(-1);
    try {
      const url =
        localUri ??
        (environmentId && resource
          ? await refreshAssetUrl(environmentId, resource, signal, "headers")
          : null);
      if (signal.aborted) return;
      if (!url) throw new Error("No file URL");
      await saveOriginalFile({
        url,
        ...(environmentId && !localUri && { headers: conveneAssetHeaders(environmentId, url) }),
        attachment: { name, mimeType: input.mimeType ?? "application/octet-stream" },
        signal,
        onProgress: ({ bytesWritten, totalBytes }) => {
          if (!signal.aborted && totalBytes > 0)
            setPercent(Math.floor((100 * bytesWritten) / totalBytes));
        },
      });
    } catch {
      if (!signal.aborted) Dialog.alert(gt`Could not save file`, gt`Try again`);
    } finally {
      pending.current = null;
      setPercent(null);
    }
  };
  if (!isConveneMobileBuild || (!localUri && !(environmentId && resource))) return null;
  const action: AppBarAction = {
    icon: percent === null ? "tray.and.arrow.down" : "xmark.circle",
    accessibilityLabel: percent === null ? gt`Download file` : gt`Cancel download`,
    onPress: () => void start(),
    separateBackground: false,
  };
  return {
    action,
    title:
      percent === null ? name : percent < 0 ? gt`Downloading…` : gt`Downloading ${{ percent }}%`,
  };
}
