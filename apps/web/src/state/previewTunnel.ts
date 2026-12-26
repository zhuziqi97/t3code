import { createPreviewTunnelUrlReader } from "@t3tools/client-runtime/state/previewTunnel";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { convenePreviewSessionAtom } from "../browser/previewTunnelPolicy";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentSession } from "./session";

/** The environment's tunnel WebSocket URL with a live media ticket, or null when unreachable. */
const readTunnelUrl = createPreviewTunnelUrlReader({
  runtime: connectionAtomRuntime,
  registry: appAtomRegistry,
  preparedConnectionAtom: environmentSession.preparedConnectionValueAtom,
});

export const readPreviewTunnelUrl = (environmentId: EnvironmentId): Promise<string | null> =>
  appAtomRegistry.get(convenePreviewSessionAtom(environmentId))
    ? Promise.resolve(null)
    : readTunnelUrl(environmentId);
