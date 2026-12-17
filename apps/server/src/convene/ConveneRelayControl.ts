import * as NodeSocket from "@effect/platform-node/NodeSocket";
import { ConveneIntegrationError } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Crypto from "effect/crypto/SecureRandom";
import * as Socket from "effect/socket/Socket";
import * as ConveneControlHeartbeat from "./ConveneControlHeartbeat.ts";
import * as ConvenePlatform from "./ConvenePlatform.ts";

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
    }),
  ),
);
const decodePong = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      TYPE: Schema.Literal("PONG"),
      CONNECTION_ID: Uuid,
      ID: Uuid,
    }),
  ),
);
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
  readonly connection: ConvenePlatform.Connection;
  readonly instanceId: string;
  readonly source: SubscriptionRef.SubscriptionRef<string | null>;
  readonly terminated: Deferred.Deferred<void>;
  stopped: Stop | undefined;
};

const stop = Effect.fn("ConveneRelayControl.stop")(function* (pairing: Pairing, reason: Stop) {
  if (pairing.stopped !== "revoked") pairing.stopped = reason;
  yield* Deferred.succeed(pairing.terminated, undefined);
});

const connect = Effect.fn("ConveneRelayControl.connect")(function* (
  pairing: Pairing,
  sourceId: string,
  url: string,
  credential: Credential,
  recordResume: (token: string) => void,
) {
  const crypto = yield* Crypto.SecureRandom;
  const socket = yield* Socket.makeWebSocket(url, { openTimeout: "10 seconds" }).pipe(
    Effect.provide(NodeSocket.layerWebSocketConstructor),
  );
  const writer = yield* socket.writer;
  const { pull } = yield* socket.reader;
  const requireSource = SubscriptionRef.get(pairing.source).pipe(
    Effect.flatMap((id) =>
      id === sourceId
        ? Effect.void
        : Effect.fail(
            new ConveneIntegrationError({ operation: "relay-control", code: "SOURCE_CHANGED" }),
          ),
    ),
  );
  yield* requireSource;
  yield* writer.write(
    encodeJson({
      TYPE: "RUNNER_HELLO",
      VERSION: 1,
      RUNNER_ID: pairing.connection.runnerId,
      INSTANCE_ID: pairing.instanceId,
      ...credential,
    }),
  );
  const [first] = yield* pull.pipe(Effect.timeout("10 seconds"));
  const decoded = decodeReady(frameText(first));
  if (Option.isNone(decoded) || decoded.value.RUNNER_ID !== pairing.connection.runnerId) {
    return yield* new ConveneIntegrationError({
      operation: "relay-control",
      code: "INVALID_READY",
    });
  }
  yield* requireSource;
  const ready = decoded.value;
  recordResume(ready.RESUME_TOKEN);

  const heartbeat = yield* ConveneControlHeartbeat.make();
  yield* heartbeat.start;
  const pending = new Set<string>();
  const ping = Effect.gen(function* () {
    const id = yield* crypto.uuidV4();
    pending.add(id);
    yield* writer.write(encodeJson({ TYPE: "PING", CONNECTION_ID: ready.CONNECTION_ID, ID: id }));
  });
  const read = Effect.gen(function* () {
    while (true) {
      for (const frame of yield* pull) {
        const pong = decodePong(frameText(frame));
        if (
          Option.isSome(pong) &&
          pong.value.CONNECTION_ID === ready.CONNECTION_ID &&
          pending.has(pong.value.ID)
        ) {
          pending.clear();
          yield* heartbeat.acknowledge;
        }
      }
    }
  });
  yield* Effect.raceAllFirst([
    read,
    ping.pipe(Effect.repeat(Schedule.spaced("15 seconds"))),
    heartbeat.watch,
  ]);
});

const supervise = Effect.fn("ConveneRelayControl.supervise")(function* (pairing: Pairing) {
  const platform = yield* ConvenePlatform.ConvenePlatform;
  let resume: { url: string; token: string } | undefined;
  let blockedSource: string | undefined;
  let retrySource: string | undefined;
  let retrySeconds = 3;
  const sourceChanged = (connectionId: string) =>
    SubscriptionRef.changes(pairing.source).pipe(
      Stream.filter((id) => id !== connectionId),
      Stream.runHead,
      Effect.as(null),
    );
  const backOff = Effect.fnUntraced(function* (connectionId: string) {
    yield* sourceChanged(connectionId).pipe(Effect.timeoutOption(`${retrySeconds} seconds`));
    retrySeconds = Math.min(retrySeconds * 2, 30);
  });
  while (!pairing.stopped) {
    const current = yield* SubscriptionRef.changes(pairing.source).pipe(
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
      resume = undefined;
    } else {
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
    const result = yield* Effect.result(
      connect(pairing, connectionId, offer.url, offer.credential, (token) => {
        ready = true;
        retrySeconds = 3;
        resume = { url: offer.url, token };
      }).pipe(Effect.scoped, Effect.withTracerEnabled(false)),
    );
    if (result._tag === "Success") return;
    const code = closeCode(result.failure);
    if (code === 4003 || code === 4009) {
      yield* stop(pairing, code === 4003 ? "revoked" : "replaced");
      return;
    }
    if (code === 4001 && !ready && "RESUME_TOKEN" in offer.credential) continue;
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
    current = {
      connection: paired,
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
