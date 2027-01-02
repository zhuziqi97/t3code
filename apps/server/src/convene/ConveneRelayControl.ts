import { makePreauth, type Preauth } from "./ConvenePreauth.ts";
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import {
  CONVENE_LONG_SESSION_LEASE_CAPABILITY,
  CONVENE_PEER_LINK_CAPABILITY,
  CONVENE_NO_HEARTBEAT_CAPABILITY,
  CONVENE_PREAUTH_CAPABILITY,
  CONVENE_SESSION_LEASE_CAPABILITY,
  ConveneIntegrationError,
} from "@t3tools/contracts/convene";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Crypto from "effect/crypto/SecureRandom";
import * as Socket from "effect/socket/Socket";
import * as ConveneControlHeartbeat from "./ConveneControlHeartbeat.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ConveneDataChannel from "./ConveneDataChannel.ts";
import * as ConvenePlatform from "./ConvenePlatform.ts";
import * as ConveneSessionLeases from "./ConveneSessionLeases.ts";
import * as ConveneWeb from "./ConveneWeb.ts";

const Uuid = Schema.String.check(Schema.isUUID());
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const RelayUrl = Schema.String.check(
  Schema.makeFilter(
    (value) => {
      try {
        const url = new URL(value);
        return (
          url.protocol === "wss:" &&
          url.pathname.endsWith("/runner/control") &&
          !url.username &&
          !url.password &&
          !url.search &&
          !url.hash
        );
      } catch {
        return false;
      }
    },
    { expected: "a WSS runner control URL without credentials, query or fragment" },
  ),
);
const Handoff = Schema.Struct({
  relay_url: RelayUrl,
  token: Schema.NonEmptyString,
  expires_at: Schema.DateTimeUtcFromString,
});
const decodeReady = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      TYPE: Schema.Literal("RUNNER_READY"),
      VERSION: Schema.Literal(1),
      RUNNER_ID: Schema.String,
      CONNECTION_ID: Uuid,
      RESUME_TOKEN: Schema.NonEmptyString,
      HEARTBEAT_INTERVAL_SECONDS: Schema.Literal(15),
      HEARTBEAT_TIMEOUT_SECONDS: Schema.Literal(35),
      CAPABILITIES: Schema.optional(Schema.Array(Schema.String)),
    }),
  ),
);
const decodePong = Schema.decodeUnknownOption(
  Schema.Struct({ TYPE: Schema.Literal("PONG"), CONNECTION_ID: Uuid, ID: Uuid }),
);
const decodeFrame = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const frameText = (frame: string | Uint8Array | Socket.CloseEvent) =>
  typeof frame === "string"
    ? frame
    : frame instanceof Uint8Array
      ? new TextDecoder().decode(frame)
      : "";

export function closeCode(error: unknown) {
  return Socket.isSocketError(error) && error.reason._tag === "SocketCloseError"
    ? error.reason.code
    : undefined;
}

type Stop = "revoked" | "replaced";
type Credential = { readonly HANDOFF_TOKEN: string } | { readonly RESUME_TOKEN: string };
type Pairing = {
  readonly preauth: Preauth;
  readonly environmentId: string;
  readonly connection: ConvenePlatform.Connection;
  readonly instanceId: string;
  readonly source: SubscriptionRef.SubscriptionRef<string | null>;
  readonly terminated: Deferred.Deferred<void>;
  stopped: Stop | undefined;
};

const stop = Effect.fn("ConveneRelayControl.stop")(function* (pairing: Pairing, reason: Stop) {
  pairing.preauth.disable();
  if (pairing.stopped !== "revoked") pairing.stopped = reason;
  yield* Deferred.succeed(pairing.terminated, undefined);
});

const connect = Effect.fn("ConveneRelayControl.connect")(function* (
  pairing: Pairing,
  sourceId: string | null,
  url: string,
  credential: Credential,
  leases: Effect.Success<ReturnType<typeof ConveneSessionLeases.make>>,
  canResumeGrant: () => boolean,
  recordResume: (token: string, leaseCapable: boolean, preauth: boolean) => void,
) {
  const crypto = yield* Crypto.SecureRandom;
  const requireSource = Effect.gen(function* () {
    const current = yield* SubscriptionRef.get(pairing.source);
    if (current !== null && (sourceId === null || current === sourceId)) return;
    if ("RESUME_TOKEN" in credential && (canResumeGrant() || (yield* leases.hasLiveLease))) return;
    return yield* new ConveneIntegrationError({
      operation: "relay-control",
      code: "SOURCE_CHANGED",
    });
  });
  yield* requireSource;
  const socket = yield* Socket.makeWebSocket(url, { openTimeout: "10 seconds" }).pipe(
    Effect.provide(NodeSocket.layerWebSocketConstructor),
  );
  const writer = yield* socket.writer;
  const { pull } = yield* socket.reader;
  const endpoint = new URL(url);
  let dataUrl: string | undefined;
  if (endpoint.pathname.endsWith("/_convene/runner/control")) {
    endpoint.pathname = endpoint.pathname.replace(/\/runner\/control$/u, "/data");
    dataUrl = endpoint.href;
  }
  const capabilities = [
    CONVENE_NO_HEARTBEAT_CAPABILITY,
    CONVENE_PREAUTH_CAPABILITY,
    ...(dataUrl
      ? [
          CONVENE_PEER_LINK_CAPABILITY,
          CONVENE_SESSION_LEASE_CAPABILITY,
          CONVENE_LONG_SESSION_LEASE_CAPABILITY,
        ]
      : []),
  ];
  const send = (frame: object) => writer.write(encodeJson(frame));
  yield* requireSource;
  yield* send({
    TYPE: "RUNNER_HELLO",
    VERSION: 1,
    RUNNER_ID: pairing.connection.runnerId,
    INSTANCE_ID: pairing.instanceId,
    CAPABILITIES: capabilities,
    ...credential,
  });
  const [first, ...initialFrames] = yield* pull.pipe(Effect.timeout("10 seconds"));
  const decoded = decodeReady(frameText(first));
  if (Option.isNone(decoded) || decoded.value.RUNNER_ID !== pairing.connection.runnerId) {
    return yield* new ConveneIntegrationError({
      operation: "relay-control",
      code: "INVALID_READY",
    });
  }
  yield* requireSource;
  const ready = decoded.value;
  const negotiated = (capability: (typeof capabilities)[number]) =>
    capabilities.includes(capability) && (ready.CAPABILITIES?.includes(capability) ?? false);
  const leaseCapable = negotiated(CONVENE_SESSION_LEASE_CAPABILITY);
  const noHeartbeat = negotiated(CONVENE_NO_HEARTBEAT_CAPABILITY);
  const preauth =
    leaseCapable &&
    noHeartbeat &&
    negotiated(CONVENE_LONG_SESSION_LEASE_CAPABILITY) &&
    negotiated(CONVENE_PREAUTH_CAPABILITY)
      ? pairing.preauth
      : undefined;
  if (sourceId === null && !preauth && !(yield* leases.hasLiveLease))
    return yield* new ConveneIntegrationError({
      operation: "relay-control",
      code: "INVALID_READY",
    });
  recordResume(ready.RESUME_TOKEN, leaseCapable, !!preauth);
  yield* Effect.logInfo("Convene relay control ready", {
    sourceConnectionId: sourceId,
    relayConnectionId: ready.CONNECTION_ID,
    resumed: "RESUME_TOKEN" in credential,
    noHeartbeat,
    leaseCapable,
  });

  const heartbeat = noHeartbeat ? undefined : yield* ConveneControlHeartbeat.make();
  if (heartbeat) yield* heartbeat.start;
  const handleLease =
    leaseCapable && dataUrl !== undefined
      ? yield* Layer.build(ConveneWeb.layer).pipe(
          Effect.flatMap((web) =>
            leases.connect({
              connectionId: ready.CONNECTION_ID,
              ...(preauth ? { preauth, createWeb: ConveneWeb.make.pipe(Effect.orDie) } : {}),
              dataUrl,
              peerEnvironmentId: negotiated(CONVENE_PEER_LINK_CAPABILITY)
                ? pairing.environmentId
                : undefined,
              longLease: negotiated(CONVENE_LONG_SESSION_LEASE_CAPABILITY),
              send,
              open: (frame, receivedAt, peerLink, authorized) =>
                ConveneDataChannel.open(pairing.connection.baseUrl, frame, send, {
                  receivedAt,
                  peerLink,
                  noHeartbeat,
                }).pipe(
                  authorized
                    ? Effect.provideService(ConveneWeb.ConveneWeb, authorized)
                    : Effect.provide(web),
                  Effect.catch(() => Effect.logWarning("Convene relay data connection failed.")),
                ),
            }),
          ),
        )
      : undefined;
  const pending = new Set<string>();
  const ping = Effect.gen(function* () {
    const id = yield* crypto.uuidV4();
    pending.add(id);
    yield* send({ TYPE: "PING", CONNECTION_ID: ready.CONNECTION_ID, ID: id });
  });
  const read = Effect.gen(function* () {
    let frames: ReadonlyArray<Parameters<typeof frameText>[0]> = initialFrames;
    while (true) {
      for (const frame of frames) {
        const decoded = decodeFrame(frameText(frame));
        if (Option.isNone(decoded)) continue;
        const pong = decodePong(decoded.value);
        if (
          heartbeat &&
          Option.isSome(pong) &&
          pong.value.CONNECTION_ID === ready.CONNECTION_ID &&
          pending.has(pong.value.ID)
        ) {
          pending.clear();
          yield* heartbeat.acknowledge;
        } else if (handleLease && Option.isNone(pong)) yield* handleLease(decoded.value);
      }
      frames = yield* pull;
    }
  });
  if (!heartbeat) return yield* read;
  yield* Effect.raceAllFirst([
    read,
    ping.pipe(Effect.repeat(Schedule.spaced("15 seconds"))),
    heartbeat.watch,
  ]);
});

const supervise = Effect.fn("ConveneRelayControl.supervise")(function* (pairing: Pairing) {
  const platform = yield* ConvenePlatform.ConvenePlatform;
  const leases = yield* ConveneSessionLeases.make();
  const clock = yield* Clock.Clock;
  let resume: { url: string; token: string; leaseCapable: boolean; preauth: boolean } | undefined;
  let resumeUntil = 0n;
  const canResumeGrant = () =>
    !!resume?.preauth &&
    pairing.preauth.hasGrants() &&
    clock.monotonicTimeNanosUnsafe() < resumeUntil;
  let blockedSource: string | null | undefined;
  let retrySource: string | null | undefined;
  let retrySeconds = 3;
  const sourceChanged = (connectionId: string | null) =>
    SubscriptionRef.changes(pairing.source).pipe(
      Stream.filter((id) => id !== connectionId),
      Stream.runHead,
      Effect.as(null),
    );
  const backOff = Effect.fnUntraced(function* (connectionId: string | null) {
    yield* sourceChanged(connectionId).pipe(Effect.timeoutOption(`${retrySeconds} seconds`));
    retrySeconds = Math.min(retrySeconds * 2, 30);
  });
  while (!pairing.stopped) {
    const offline =
      blockedSource !== null &&
      resume?.leaseCapable &&
      (yield* SubscriptionRef.get(pairing.source)) === null &&
      (canResumeGrant() || (yield* leases.hasLiveLease));
    const current = offline
      ? Option.some(null)
      : yield* SubscriptionRef.changes(pairing.source).pipe(
          Stream.filter((id): id is string => id !== null && id !== blockedSource),
          Stream.runHead,
        );
    if (Option.isNone(current)) return;
    const connectionId = current.value;
    if (connectionId !== retrySource) {
      retrySource = connectionId;
      retrySeconds = 3;
    }
    let offer: { url: string; credential: Credential };
    if (resume) {
      offer = { url: resume.url, credential: { RESUME_TOKEN: resume.token } };
    } else {
      if (connectionId === null) continue;
      const startedAt = yield* Clock.currentTimeMillis;
      const ticket = yield* Effect.raceFirst(
        Effect.result(
          platform
            .request(
              "execution-runners/relay-control/handoff",
              { connection_id: connectionId, instance_id: pairing.instanceId },
              Handoff,
              pairing.connection,
            )
            .pipe(Effect.timeout("10 seconds"), Effect.withTracerEnabled(false)),
        ),
        sourceChanged(connectionId),
      );
      if (ticket === null) continue;
      yield* Effect.logInfo("Convene relay handoff", {
        sourceConnectionId: connectionId,
        elapsedMs: (yield* Clock.currentTimeMillis) - startedAt,
        outcome: ticket._tag === "Success" ? "granted" : ticket.failure._tag,
        status:
          ticket._tag === "Failure" && ticket.failure._tag === "ConvenePlatformError"
            ? ticket.failure.status
            : undefined,
      });
      if (ticket._tag === "Failure") {
        if (
          ticket.failure._tag === "ConvenePlatformError" &&
          ticket.failure.status !== undefined &&
          ticket.failure.status < 500
        ) {
          blockedSource = connectionId;
        } else {
          yield* backOff(connectionId);
        }
        continue;
      }
      if (DateTime.toEpochMillis(ticket.success.expires_at) <= (yield* Clock.currentTimeMillis)) {
        blockedSource = connectionId;
        continue;
      }
      offer = {
        url: ticket.success.relay_url,
        credential: { HANDOFF_TOKEN: ticket.success.token },
      };
    }
    if (connectionId !== (yield* SubscriptionRef.get(pairing.source))) continue;

    let ready = false;
    const startedAt = yield* Clock.currentTimeMillis;
    const result = yield* Effect.result(
      connect(
        pairing,
        connectionId,
        offer.url,
        offer.credential,
        leases,
        canResumeGrant,
        (token, leaseCapable, preauth) => {
          ready = true;
          retrySeconds = 3;
          resume = { url: offer.url, token, leaseCapable, preauth };
        },
      ).pipe(Effect.scoped, Effect.withTracerEnabled(false)),
    );
    if (result._tag === "Success") return;
    // Only a previously established control channel gets the relay's 35s resume window.
    if (ready) resumeUntil = clock.monotonicTimeNanosUnsafe() + 35_000_000_000n;
    const code = closeCode(result.failure);
    if (!ready) {
      const error = result.failure;
      const outcome = Socket.isSocketError(error)
        ? error.reason._tag
        : error._tag === "ConveneIntegrationError"
          ? error.code
          : "READY_TIMEOUT";
      if (outcome !== "SOURCE_CHANGED")
        yield* Effect.logInfo("Convene relay control failed before ready", {
          sourceConnectionId: connectionId,
          resumed: "RESUME_TOKEN" in offer.credential,
          elapsedMs: (yield* Clock.currentTimeMillis) - startedAt,
          outcome,
          code,
        });
    }
    if (code === 4003 || code === 4009) {
      yield* stop(pairing, code === 4003 ? "revoked" : "replaced");
      return;
    }
    if (code === 4001 && !ready && "RESUME_TOKEN" in offer.credential) {
      resume = undefined;
      continue;
    }
    if (
      result.failure._tag === "ConveneIntegrationError" &&
      result.failure.code === "SOURCE_CHANGED"
    )
      continue;
    if (
      code === 4001 ||
      code === 4002 ||
      (result.failure._tag === "ConveneIntegrationError" && result.failure.code === "INVALID_READY")
    ) {
      blockedSource = connectionId;
      continue;
    }
    yield* backOff(connectionId);
  }
});

export const make = Effect.fn("ConveneRelayControl.make")(function* () {
  const crypto = yield* Crypto.SecureRandom;
  const worker = yield* FiberHandle.make<void>();
  let current: Pairing | undefined;
  const reconcile = Effect.fn("ConveneRelayControl.reconcile")(function* (
    connection: Option.Option<ConvenePlatform.Connection>,
    manual: boolean,
  ) {
    if (Option.isNone(connection)) {
      current = undefined;
      yield* FiberHandle.clear(worker);
      return undefined;
    }
    const paired = connection.value;
    const existing = current;
    const samePairing =
      existing?.connection.runnerId === paired.runnerId &&
      existing.connection.refreshCredential === paired.refreshCredential;
    const manuallyReplacing = manual && existing?.stopped === "replaced";
    if (samePairing && existing.connection.baseUrl === paired.baseUrl && !manuallyReplacing)
      return existing;

    yield* FiberHandle.clear(worker);
    const environmentId = yield* (yield* ServerEnvironment.ServerEnvironmentIdentity)
      .getEnvironmentId;
    current = {
      connection: paired,
      environmentId,
      preauth: makePreauth(paired.runnerId, environmentId),
      instanceId: samePairing && !manuallyReplacing ? existing.instanceId : yield* crypto.uuidV4(),
      source: yield* SubscriptionRef.make<string | null>(null),
      terminated: yield* Deferred.make<void>(),
      stopped: samePairing && !manuallyReplacing ? existing.stopped : undefined,
    };
    if (!current.stopped) yield* FiberHandle.run(worker, supervise(current));
    return current;
  });
  const stopReplaced = Effect.fn("ConveneRelayControl.stopReplaced")(function* (pairing: Pairing) {
    if (pairing !== current) return;
    yield* stop(pairing, "replaced");
    yield* FiberHandle.clear(worker);
  });
  return { reconcile, stopReplaced };
});
