import * as NodeWS from "@effect/platform-node/NodeWS";
import { AuthStandardClientScopes } from "@t3tools/contracts/auth";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as Socket from "effect/socket/Socket";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpMethod from "effect/http/HttpMethod";
import * as HttpServer from "effect/http/HttpServer";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ConveneSocket from "./ConveneSocket.ts";

const peerRoutes = new Set([
  "GET /.well-known/t3/environment",
  "POST /oauth/mcp/register",
  "POST /oauth/mcp/decision",
  "POST /oauth/mcp/token",
  "POST /oauth/mcp/revoke",
  "POST /mcp",
  "POST /api/peer-link/client-pairing",
  "GET /api/links/thread/stream",
  "GET /api/links/thread/history",
  "GET /api/links/thread/item",
]);
const peerHeaders = new Set([
  "accept",
  "content-type",
  "mcp-session-id",
  "mcp-protocol-version",
  "t3-mode-limit",
  "t3-sender-thread",
  "t3-question-cursor",
  "t3-link-label",
  "x-c3-peer-authorization",
]);

export const CONVENE_NO_HEARTBEAT_HEADER = "x-c3-convene-no-heartbeat";

export class ConveneWebError extends Schema.TaggedError<ConveneWebError>()("ConveneWebError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "The native web connection failed.";
  }
}

export class ConveneWeb extends Context.Service<
  ConveneWeb,
  {
    readonly extendUntil: (until: number) => Effect.Effect<boolean>;
    readonly http: (input: {
      readonly peerLink?: boolean;
      readonly method: HttpMethod.HttpMethod;
      readonly path: string;
      readonly headers: ReadonlyArray<readonly [string, string]>;
      readonly body: Stream.Stream<Uint8Array, Socket.SocketError | Schema.SchemaError>;
    }) => Effect.Effect<HttpClientResponse.HttpClientResponse, ConveneWebError>;
    readonly websocket: (
      path: string,
      protocol: string | null,
      noHeartbeat?: boolean,
    ) => Effect.Effect<Socket.Socket, ConveneWebError, Scope.Scope>;
  }
>()("t3/convene/ConveneWeb") {}

export const make = Effect.gen(function* () {
  const server = yield* HttpServer.HttpServer;
  if (server.address._tag === "UnixPathAddress")
    return yield* new ConveneWebError({
      cause: new Error("Convene Web requires the native TCP listener."),
    });
  const port = server.address.port;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const http = yield* HttpClient.HttpClient;
  const lock = yield* Semaphore.make(1);
  let deadline: number | undefined;
  let session: EnvironmentAuth.IssuedBearerSession | undefined;
  const credential = lock
    .withPermit(
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        if (session && DateTime.toEpochMillis(now) < DateTime.toEpochMillis(session.expiresAt))
          return session.token;
        if (deadline !== undefined && (session || deadline <= DateTime.toEpochMillis(now)))
          return yield* new ConveneWebError({ cause: new Error("Permit expired") });
        if (session) yield* auth.revokeSession(session.sessionId);
        session = yield* auth.issueSession({
          subject: EnvironmentAuth.CONVENE_WEB_SESSION_SUBJECT,
          label: "Convene Web",
          scopes: AuthStandardClientScopes,
          ttl:
            deadline === undefined
              ? Duration.hours(12)
              : Duration.millis(deadline - DateTime.toEpochMillis(now)),
        });
        return session.token;
      }),
    )
    .pipe(Effect.mapError((cause) => new ConveneWebError({ cause })));
  yield* Effect.addFinalizer(() =>
    session ? auth.revokeSession(session.sessionId).pipe(Effect.orDie) : Effect.void,
  );

  // A reverse route always terminates at this environment, regardless of the
  // browser's Host, Cookie, Authorization, or an absolute URL in its path.
  const localUrl = (path: string) => {
    const incoming = new URL(path, "http://native");
    const url = new URL(`http://127.0.0.1:${port}`);
    url.pathname = incoming.pathname;
    url.search = incoming.search;
    return url;
  };
  return ConveneWeb.of({
    extendUntil: Effect.fn("ConveneWeb.extendUntil")((until: number) =>
      lock.withPermit(
        Effect.gen(function* () {
          const now = DateTime.toEpochMillis(yield* DateTime.now);
          if (until <= now || (deadline !== undefined && (deadline <= now || until < deadline)))
            return false;
          if (session && until > DateTime.toEpochMillis(session.expiresAt)) {
            const expiresAt = DateTime.makeUnsafe(until);
            if (!session.extendConvene || !(yield* session.extendConvene(expiresAt))) return false;
            session = { ...session, expiresAt };
          }
          deadline = until;
          return true;
        }),
      ),
    ),
    http: Effect.fn("ConveneWeb.http")(function* (input) {
      const url = localUrl(input.path);
      if (input.peerLink && !peerRoutes.has(`${input.method} ${url.pathname}`))
        return yield* new ConveneWebError({ cause: new Error("Unsupported peer link route") });
      const headers = Object.fromEntries(
        input.headers
          .filter(([key]) =>
            input.peerLink
              ? peerHeaders.has(key.toLowerCase())
              : ![
                  "authorization",
                  "cookie",
                  "host",
                  "content-length",
                  "accept-encoding",
                  CONVENE_NO_HEARTBEAT_HEADER,
                ].includes(key.toLowerCase()),
          )
          .map(([key, value]) => [key.toLowerCase(), value]),
      );
      // Peer channels authenticate at the native OAuth and MCP endpoints, never as the owner.
      if (input.peerLink) {
        const bearer = headers["x-c3-peer-authorization"];
        delete headers["x-c3-peer-authorization"];
        if (bearer) headers.authorization = bearer;
      } else headers.authorization = `Bearer ${yield* credential}`;
      let request = HttpClientRequest.make(input.method)(url.toString()).pipe(
        HttpClientRequest.setHeaders(headers),
        HttpClientRequest.setHeader("accept-encoding", "identity"),
      );
      if (input.method !== "GET" && input.method !== "HEAD")
        request = HttpClientRequest.bodyStream(request, input.body, {
          contentType: headers["content-type"],
        });
      return yield* http
        .execute(request)
        .pipe(Effect.mapError((cause) => new ConveneWebError({ cause })));
    }),
    websocket: Effect.fn("ConveneWeb.websocket")(function* (path, protocol, noHeartbeat) {
      const token = yield* credential;
      const url = localUrl(path);
      url.protocol = "ws:";
      const socket = yield* Effect.acquireRelease(
        Effect.sync(
          () =>
            new NodeWS.WebSocket(url, protocol ?? [], {
              headers: {
                authorization: `Bearer ${token}`,
                ...(noHeartbeat ? { [CONVENE_NO_HEARTBEAT_HEADER]: "1" } : {}),
              },
            }),
        ),
        (socket) => Effect.sync(() => ConveneSocket.close(socket)),
      );
      return yield* ConveneSocket.make(socket);
    }),
  });
});

/** One native auth session belongs to one Convene control connection. */
export const layer = Layer.effect(ConveneWeb, make);
