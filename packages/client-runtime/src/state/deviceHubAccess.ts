/**
 * `<img>`, `EventSource`, and `WebSocket` cannot set bearer or DPoP headers, so bearer and DPoP
 * connections mint a short-lived WebSocket ticket and pass it as `wsTicket`, the same way the
 * app's own `/ws` upgrade authenticates. Callers fetch a fresh one each time they (re)connect a
 * stream.
 */
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import { issueWebSocketTicketWithFallback } from "../authorization/remote.ts";
import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import type { PreparedConnection } from "../connection/model.ts";
import { environmentEndpointUrl } from "../environment/endpoint.ts";
import * as ManagedRelay from "../relay/managedRelay.ts";
import {
  RemoteEnvironmentAuthFetchError,
  type RemoteEnvironmentRequestError,
} from "../rpc/http.ts";
import { executeAuthenticatedEnvironmentHttpRequest } from "./environmentHttpAuth.ts";
import type { DeviceHubAccess } from "../device/hubAccess.ts";

export { type DeviceHubAccess, withDeviceHubQuery } from "../device/hubAccess.ts";

const TICKET_TIMEOUT_MS = 8_000;

/** Reusable across media requests until it expires; only for connections that send credentials. */
export const mintMediaTicket = Effect.fn("clientRuntime.state.mintMediaTicket")(function* (
  prepared: PreparedConnection,
) {
  const signer = yield* Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner);
  const remoteAuthorization = yield* Effect.serviceOption(
    RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization,
  );
  // Each attempt signs its own URL, so the bare-path fallback carries a matching DPoP proof.
  return yield* issueWebSocketTicketWithFallback("media", (use) =>
    executeAuthenticatedEnvironmentHttpRequest({
      prepared,
      signer,
      remoteAuthorization,
      group: "auth",
      method: "POST",
      url: (urls) =>
        use === undefined ? urls.webSocketTicket() : urls.webSocketTicketFor({ params: { use } }),
      timeoutMs: TICKET_TIMEOUT_MS,
      request: ({ client, headers }) =>
        use === undefined
          ? client.webSocketTicket({ headers })
          : client.webSocketTicketFor({ headers, params: { use } }),
    }),
  );
});

export const conveneMediaTicket = Effect.fn("clientRuntime.state.conveneMediaTicket")(function* (
  prepared: PreparedConnection,
  scope: "browser" | "device" | "tunnel" | `asset.${string}`,
) {
  const auth = prepared.httpAuthorization;
  if (
    !prepared.authenticatedDiscovery ||
    auth?._tag !== "Bearer" ||
    !prepared.httpBaseUrl.includes("/_sessions/")
  )
    return undefined;
  const url = new URL(environmentEndpointUrl(prepared.httpBaseUrl, "/_session/media"));
  url.searchParams.set("scope", scope);
  return yield* HttpClient.post(url, { headers: { Authorization: "Bearer " + auth.token } }).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap((response) => response.json),
    Effect.flatMap((data) =>
      data &&
      typeof data === "object" &&
      "ticket" in data &&
      typeof data.ticket === "string" &&
      data.ticket
        ? Effect.succeed(data.ticket)
        : Effect.fail("Missing media ticket" as const),
    ),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error", credentials: "omit" }),
    Effect.timeout(TICKET_TIMEOUT_MS),
    Effect.mapError(
      (cause) =>
        new RemoteEnvironmentAuthFetchError({ message: "Convene media connection failed", cause }),
    ),
  );
});

export const convenePreviewAsset = Effect.fn("clientRuntime.state.convenePreviewAsset")(function* (
  prepared: PreparedConnection,
  uri: string,
) {
  const prefix = environmentEndpointUrl(prepared.httpBaseUrl, "/api/assets/");
  if (!prepared.authenticatedDiscovery || !uri.startsWith(prefix)) return uri;
  const signature = /^[A-Za-z0-9_-]+\.([A-Za-z0-9_-]+)\//.exec(uri.slice(prefix.length))?.[1];
  if (!signature) return uri;
  const grant = yield* conveneMediaTicket(prepared, `asset.${signature}`);
  if (!grant) return uri;
  const url = new URL(uri);
  url.searchParams.set("conveneMedia", grant);
  return url.toString();
});

export const resolveDeviceHubAccess = Effect.fn("clientRuntime.state.resolveDeviceHubAccess")(
  function* (input: {
    readonly prepared: PreparedConnection;
    readonly hubBasePath: string;
  }): Effect.fn.Return<DeviceHubAccess, RemoteEnvironmentRequestError, HttpClient.HttpClient> {
    const httpBase = environmentEndpointUrl(input.prepared.httpBaseUrl, input.hubBasePath);
    const wsBase = httpBase.replace(/^http/, "ws");
    if (input.prepared.httpAuthorization === null) {
      return { httpBase, wsBase, query: {}, credentials: true };
    }
    const ticket = yield* mintMediaTicket(input.prepared);
    const media = yield* conveneMediaTicket(
      input.prepared,
      input.hubBasePath === "/api/device-hub" ? "device" : "browser",
    );
    return {
      httpBase,
      wsBase,
      query: { wsTicket: Redacted.value(ticket.ticket), ...(media && { conveneMedia: media }) },
      credentials: false,
    };
  },
);
