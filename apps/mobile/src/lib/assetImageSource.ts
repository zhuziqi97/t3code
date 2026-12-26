import { assetImageCacheKey } from "@t3tools/client-runtime/state/asset-image-cache-key";
import type { AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ImageSource } from "expo-image";

export function assetImageSource(
  environmentId: EnvironmentId,
  resource: AssetResource,
  uri: string,
  fileRevision?: string,
): ImageSource {
  const cacheKey = assetImageCacheKey(environmentId, resource, fileRevision);
  // Direct images do not need the connection runtime.
  const headers = uri.includes("/_sessions/")
    ? (
        require("./conveneAssetHeaders") as typeof import("./conveneAssetHeaders")
      ).conveneAssetHeaders(environmentId, uri)
    : undefined;
  return { uri, ...(cacheKey && { cacheKey }), ...(headers && { headers }) };
}
