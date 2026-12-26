import { environmentSession } from "../state/session";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import { appAtomRegistry } from "../state/atom-registry";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";

export function conveneAssetHeaders(environmentId: EnvironmentId, uri: string) {
  const peerUpload =
    /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/[0-9a-f-]{36}\/api\/attachments\/upload\/[\w-]+(?:\.[\w-]+)?$/u.test(
      uri,
    );
  if (!peerUpload && !uri.includes("/_sessions/")) return undefined;
  const current = appAtomRegistry.get(
    environmentSession.preparedConnectionValueAtom(environmentId),
  );
  if (Option.isNone(current)) return undefined;
  const auth = current.value.httpAuthorization;
  if (auth?._tag !== "Bearer" || auth.token.startsWith("convene-peer-local-") !== peerUpload)
    return undefined;
  return conveneMediaHeaders(current.value, uri);
}

export function conveneMediaHeaders(
  {
    authenticatedDiscovery,
    httpBaseUrl,
    httpAuthorization,
  }: Pick<PreparedConnection, "httpBaseUrl" | "authenticatedDiscovery" | "httpAuthorization">,
  uri: string,
) {
  if (!authenticatedDiscovery || httpAuthorization?._tag !== "Bearer") return undefined;
  const base = httpBaseUrl.replace(/\/+$/, "") + "/api/";
  if (!uri.startsWith(base + "assets/") && !uri.startsWith(base + "attachments/upload/"))
    return undefined;
  return { Authorization: "Bearer " + httpAuthorization.token };
}
