import type { ScheduledTaskWebhookEndpoint } from "@t3tools/contracts/scheduledTask";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";
import type { ConnectionCatalogEntry } from "./connection/catalog.ts";
import type { PreparedConnection } from "./connection/model.ts";
import { isPreparedConveneRoute } from "./connection/routes.ts";
import { environmentEndpointUrl } from "./environment/endpoint.ts";

export interface WebhookAddress {
  readonly address: string;
  readonly copyable: boolean;
  readonly note: string | null;
}

export function webhookAddress(
  endpoint: ScheduledTaskWebhookEndpoint,
  connection: Pick<PreparedConnection, "target" | "httpBaseUrl"> | null,
  entry: ConnectionCatalogEntry | undefined,
  resolve: M = mSource,
): WebhookAddress {
  if (endpoint.url !== null) {
    return { address: endpoint.url, copyable: true, note: null };
  }
  const httpBaseUrl = connection?.httpBaseUrl;
  if (
    httpBaseUrl === undefined ||
    (entry !== undefined && isPreparedConveneRoute(entry, connection?.target)) ||
    httpBaseUrl.includes("/_sessions/") ||
    httpBaseUrl.includes("/client-web/")
  ) {
    return {
      address: endpoint.path,
      copyable: false,
      note: resolve(msg("Use this path with a direct server address or your own reverse proxy.")),
    };
  }
  return {
    address: environmentEndpointUrl(httpBaseUrl, endpoint.path),
    copyable: true,
    note: isLocalLoopbackHost(new URL(httpBaseUrl).hostname)
      ? resolve(msg("Only this computer can call this address."))
      : resolve(
          msg(
            "The sender must be able to reach this address over your network, Tailscale or a reverse proxy.",
          ),
        ),
  };
}
