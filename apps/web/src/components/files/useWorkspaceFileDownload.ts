import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";

import { resolveAssetUrl } from "~/assets/assetUrls";
import { assetEnvironment } from "~/state/assets";
import { readPreparedConnection, useEnvironmentScope } from "~/state/session";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";

import { useFileDownload } from "./useFileDownload";

export function useWorkspaceFileDownload(environmentId: EnvironmentId | null) {
  const download = useFileDownload();
  const canReadFiles = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const createUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  if (!canReadFiles || environmentId === null) return null;
  return (cwd: string, path: string | Promise<string>) =>
    download.start({
      name: path,
      async prepare() {
        const httpBaseUrl = readPreparedConnection(environmentId)?.httpBaseUrl;
        if (!httpBaseUrl) return null;
        const result = await createUrl({
          environmentId,
          input: {
            resource: {
              _tag: "draft-workspace-file",
              cwd,
              path: await path,
              disposition: "attachment",
            },
          },
        });
        if (result._tag === "Failure") throw squashAtomCommandFailure(result);
        return resolveAssetUrl(httpBaseUrl, result.value.relativeUrl);
      },
    });
}
