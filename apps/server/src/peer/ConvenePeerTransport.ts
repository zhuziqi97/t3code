import { CONVENE_P2P_CAPABILITY } from "@t3tools/contracts/convene";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ConvenePeerTarget, PeerLinkError } from "@t3tools/contracts/peerLink";
import { ConvenePeerUnavailable, openConvenePeer } from "@t3tools/shared/convenePeer";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as ConvenePlatform from "../convene/ConvenePlatform.ts";

const isPeerUnavailable = Schema.is(ConvenePeerUnavailable);
const targetData = Schema.decodeUnknownSync(
  Schema.Struct({
    success: Schema.Literal(true),
    data: Schema.Struct({
      runner_id: Schema.NonEmptyString,
      environment_id: Schema.NonEmptyString,
      capabilities: Schema.Array(Schema.String),
      ice_servers: Schema.Array(Schema.String),
      transport: Schema.NullOr(Schema.Literal("CLOUD")),
    }),
  }),
);
const cloudGrant = Schema.Struct({
  runner_id: Schema.NonEmptyString,
  session_id: Schema.String.check(Schema.isUUID()),
  transport: Schema.Literal("CLOUD"),
  http_base_url: Schema.String,
  expires_at: Schema.String,
  activation_url: Schema.String,
  activation_token: Schema.NonEmptyString,
});
const handoff = Schema.encodeSync(Schema.fromJsonString(Schema.Struct({ handoff: Schema.String })));
const activation = Schema.decodeUnknownSync(Schema.Struct({ access_token: Schema.NonEmptyString }));
const reply = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      TYPE: Schema.Literal("HTTP_RESPONSE"),
      STATUS: Schema.Int.check(Schema.isBetween({ minimum: 200, maximum: 599 })),
      HEADERS: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
    }),
  ),
);
const done = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ TYPE: Schema.Literal("HTTP_DONE") })),
);
const root = "execution-runners/peer-links";
const unavailable = (message: string) => new PeerLinkError({ reason: "unreachable", message });
const checkConnection = () =>
  unavailable(
    "Cannot reach the selected computer through Convene. Check that both Runners are online, paired to the same account and up to date, or use a manual address.",
  );
const sourceUnpaired = () =>
  unavailable("Pair this source environment with Convene first, or use a manual address.");
const sourceDenied = () =>
  unavailable("Convene denied this source environment access to the selected computer.");
type Peer = Awaited<ReturnType<typeof openConvenePeer>>;
type Route = {
  readonly expiresAt: number;
  readonly close: () => void;
  readonly closed: AbortSignal;
  readonly send: (path: string, init: RequestInit) => Promise<Response>;
};

async function direct(peer: Peer, path: string, init: RequestInit) {
  const channel = await peer.open("HTTP", init.signal ?? new AbortController().signal);
  try {
    await channel.write(
      JSON.stringify({
        TYPE: "HTTP_OPEN",
        ACCESS: "PEER_LINK",
        METHOD: init.method,
        PATH: path,
        HEADERS: [...new Headers(init.headers)],
      }),
    );
    if (init.body) {
      const bytes = new Uint8Array(await new Response(init.body).arrayBuffer());
      for (let offset = 0; offset < bytes.length; offset += 48 * 1024)
        await channel.write(bytes.subarray(offset, offset + 48 * 1024));
    }
    await channel.write('{"TYPE":"HTTP_END"}');
    const head = reply(await channel.read());
    const empty = head.STATUS === 204 || head.STATUS === 304;
    if (empty) {
      done(await channel.read());
      channel.close();
    }
    const body = empty
      ? null
      : new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              const frame = await channel.read();
              if (typeof frame === "string") {
                done(frame);
                controller.close();
                channel.close();
              } else controller.enqueue(frame);
            } catch (error) {
              channel.close();
              controller.error(error);
            }
          },
          cancel: channel.close,
        });
    return new Response(body, { status: head.STATUS, headers: Object.fromEntries(head.HEADERS) });
  } catch (error) {
    channel.close();
    throw error;
  }
}

// Native peer shutdown may run hours after the offer, after the Runner token rotated.
const finishSession =
  (
    platform: ConvenePlatform.ConvenePlatform["Service"],
    source: ConvenePlatform.Connection,
    fetch: typeof globalThis.fetch,
  ) =>
  async (path: "cancel" | "close", sessionId: string, signal: AbortSignal) => {
    const access = await Effect.runPromise(
      Effect.gen(function* () {
        const current = yield* platform.readConnection;
        if (
          Option.isNone(current) ||
          current.value.runnerId !== source.runnerId ||
          current.value.baseUrl !== source.baseUrl
        )
          return yield* checkConnection();
        return yield* platform.accessToken;
      }),
      { signal },
    );
    return fetch(source.baseUrl.replace(/\/$/u, "") + "/api/v1/" + root + "/" + path, {
      method: "POST",
      redirect: "error",
      signal,
      headers: {
        "Client-Protocol": "1.0",
        authorization: "Bearer " + access,
        "content-type": "application/json",
      },
      body: JSON.stringify({ session_id: sessionId }),
    });
  };

export const make = Effect.gen(function* () {
  const platform = yield* ConvenePlatform.ConvenePlatform;
  const fetch = yield* FetchHttpClient.Fetch;
  const routes = new Map<string, Route>();
  const locks = new Map<string, Semaphore.Semaphore>();
  const close = (origin: string) => {
    const route = routes.get(origin);
    routes.delete(origin);
    route?.close();
  };
  let generation = 0;
  const clear = () => {
    generation++;
    for (const origin of routes.keys()) close(origin);
  };
  yield* Effect.addFinalizer(() => Effect.sync(clear));
  yield* Stream.fromPubSub(platform.changes).pipe(
    Stream.runForEach(() => Effect.sync(clear)),
    Effect.forkScoped,
  );

  const lookupTarget = Effect.fn("ConvenePeerTransport.lookupTarget")(function* (
    source: ConvenePlatform.Connection,
    token: string,
    environmentId: string,
  ) {
    const endpoint = source.baseUrl.replace(/\/$/u, "") + "/api/v1/" + root;
    return yield* Effect.tryPromise({
      try: async (signal) => {
        const response = await fetch(
          endpoint + "/targets?environment_id=" + encodeURIComponent(environmentId),
          {
            headers: { "Client-Protocol": "1.0", authorization: "Bearer " + token },
            redirect: "error",
            signal,
          },
        );
        if (response.status === 401 || response.status === 403)
          return { status: "denied" } as const;
        if (response.status === 409) return { status: "identity-mismatch" } as const;
        if (!response.ok) return { status: "unavailable" } as const;
        const target = targetData(await response.json()).data;
        if (target.environment_id !== environmentId || target.runner_id === source.runnerId)
          return { status: "identity-mismatch" } as const;
        if (!target.capabilities.includes(CONVENE_P2P_CAPABILITY) && target.transport !== "CLOUD")
          return { status: "unavailable" } as const;
        return { status: "available", target } as const;
      },
      catch: checkConnection,
    });
  });

  const targets = Effect.fn("ConvenePeerTransport.targets")(
    function* (environmentIds: ReadonlyArray<EnvironmentId>) {
      const ids = [...new Set(environmentIds)];
      const statuses = (status: ConvenePeerTarget["status"]) =>
        ids.map((environmentId) => ({ environmentId, status }));
      if (ids.length === 0) return [];
      const paired = yield* platform.readConnection;
      if (Option.isNone(paired)) return statuses("unpaired");
      const source = paired.value;
      const token = yield* platform.accessToken;
      return yield* Effect.forEach(
        ids,
        (environmentId) =>
          lookupTarget(source, token, environmentId).pipe(
            Effect.map(({ status }) => ({ environmentId, status }) satisfies ConvenePeerTarget),
            Effect.catchTags({
              PeerLinkError: () =>
                Effect.succeed({
                  environmentId,
                  status: "unavailable",
                } satisfies ConvenePeerTarget),
            }),
          ),
        { concurrency: 4 },
      ).pipe(
        Effect.timeoutOrElse({
          duration: "5 seconds",
          orElse: () => Effect.succeed(statuses("unavailable")),
        }),
      );
    },
    (effect, environmentIds) =>
      effect.pipe(
        Effect.catchTags({
          ConvenePlatformError: (error) => {
            const status =
              error.code === "NOT_PAIRED"
                ? "unpaired"
                : error.status === 401 || error.status === 403
                  ? "denied"
                  : "unavailable";
            return Effect.succeed(
              environmentIds.map(
                (environmentId) => ({ environmentId, status }) satisfies ConvenePeerTarget,
              ),
            );
          },
        }),
      ),
  );

  const dial = Effect.fn("ConvenePeerTransport.dial")(function* (environmentId: string) {
    const paired = yield* platform.readConnection;
    if (Option.isNone(paired)) return yield* sourceUnpaired();
    const source = paired.value;
    const base = source.baseUrl.replace(/\/$/u, "");
    const token = yield* platform.accessToken;
    const finish = finishSession(platform, source, fetch);
    const found = yield* lookupTarget(source, token, environmentId);
    if (found.status === "denied") return yield* sourceDenied();
    if (found.status === "identity-mismatch") {
      return yield* new PeerLinkError({
        reason: "incompatible",
        message: "Convene could not verify the selected computer’s identity.",
      });
    }
    if (found.status !== "available") return yield* checkConnection();
    const { target } = found;
    if (target.capabilities.includes(CONVENE_P2P_CAPABILITY)) {
      const peer = yield* Effect.tryPromise({
        try: (signal) =>
          openConvenePeer({
            runnerId: target.runner_id,
            environmentId,
            baseUrl: base,
            accessToken: token,
            signal,
            iceServers: target.ice_servers,
            peerLink: { cancel: (id, signal) => finish("cancel", id, signal) },
          }),
        catch: (cause) => (isPeerUnavailable(cause) ? cause : checkConnection()),
      }).pipe(Effect.catchTags({ ConvenePeerUnavailable: () => Effect.undefined }));
      if (peer)
        return {
          expiresAt: peer.expiresAt,
          closed: peer.closed,
          close: peer.close,
          send: (path: string, init: RequestInit) => direct(peer, path, init),
        } satisfies Route;
    }
    if (target.transport !== "CLOUD")
      return yield* unavailable(
        "No direct link or CLOUD relay is available. Restore the connection or use a manual address.",
      );
    const grant = yield* platform.request(
      root + "/open",
      { runner_id: target.runner_id, environment_id: environmentId },
      cloudGrant,
      source,
    );
    // The pooled lease outlives the descriptor request and closes every stream on unlink.
    const controller = yield* Effect.sync(() => new AbortController());
    const release = () => {
      if (controller.signal.aborted) return;
      controller.abort();
      void finish("close", grant.session_id, AbortSignal.timeout(5000)).catch(() => undefined);
    };
    const url = base + "/clients/" + target.runner_id + "/_sessions/" + grant.session_id + "/";
    const expiresAt = Date.parse(grant.expires_at);
    if (
      grant.runner_id !== target.runner_id ||
      grant.http_base_url !== url ||
      grant.activation_url !== url + "_session/desktop" ||
      !(expiresAt > (yield* Clock.currentTimeMillis))
    ) {
      release();
      return yield* checkConnection();
    }
    const access = yield* Effect.tryPromise({
      try: async (signal) => {
        const result = await fetch(grant.activation_url, {
          method: "POST",
          signal,
          redirect: "error",
          headers: { "content-type": "application/json" },
          body: handoff({ handoff: grant.activation_token }),
        });
        if (!result.ok) throw new Error("Activation refused");
        return activation(await result.json()).access_token;
      },
      catch: checkConnection,
    }).pipe(Effect.onError(() => Effect.sync(release)));
    return {
      expiresAt,
      close: release,
      closed: controller.signal,
      send(path: string, init: RequestInit) {
        const headers = new Headers(init.headers);
        headers.set("authorization", "Bearer " + access);
        return fetch(url + path.slice(1), {
          ...init,
          headers,
          redirect: "error",
          signal: init.signal
            ? AbortSignal.any([init.signal, controller.signal])
            : controller.signal,
        });
      },
    } satisfies Route;
  });

  const prepare = Effect.fn("ConvenePeerTransport.prepare")(function* (origin: string) {
    const lock = locks.get(origin) ?? Semaphore.makeUnsafe(1);
    locks.set(origin, lock);
    yield* lock.withPermit(
      Effect.gen(function* () {
        const current = routes.get(origin);
        if (
          current &&
          !current.closed.aborted &&
          current.expiresAt > (yield* Clock.currentTimeMillis)
        )
          return;
        close(origin);
        const started = generation;
        const route = yield* dial(decodeURIComponent(new URL(origin).pathname.slice(1))).pipe(
          Effect.catchTags({ ConvenePlatformError: () => Effect.fail(checkConnection()) }),
        );
        if (started !== generation) {
          route.close();
          return yield* checkConnection();
        }
        routes.set(origin, route);
      }),
    );
  });
  const send: typeof globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const end = url.pathname.indexOf("/", 1);
    const origin = "convene://peer" + url.pathname.slice(0, end);
    const route = routes.get(origin);
    if (!route || route.closed.aborted || end < 0) throw new Error("Convene peer route closed");
    const headers = new Headers(init.headers);
    const bearer = headers.get("authorization");
    headers.delete("authorization");
    if (bearer) headers.set("x-c3-peer-authorization", bearer);
    try {
      const result = await route.send(url.pathname.slice(end) + url.search, { ...init, headers });
      if ([401, 403, 502, 503, 504].includes(result.status) && routes.get(origin) === route)
        close(origin);
      return result;
    } catch (error) {
      if (routes.get(origin) === route && !init.signal?.aborted) close(origin);
      throw error;
    }
  };
  return { targets, prepare, send, close };
});
