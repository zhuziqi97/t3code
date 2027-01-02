import type { Permit } from "@t3tools/shared/convenePreauth";
import type { ConveneWeb } from "./ConveneWeb.ts";
import type { Preauth } from "./ConvenePreauth.ts";
import { ConveneLeaseControl, type ConveneDataResult } from "@t3tools/contracts/convene";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import type * as Socket from "effect/socket/Socket";

type Open = Extract<typeof ConveneLeaseControl.Type, { TYPE: "OPEN_DATA_CHANNEL" }>;
const decode = Schema.decodeUnknownOption(ConveneLeaseControl);

type Lease = {
  readonly session: string;
  readonly source: string | undefined;
  readonly revision: number;
  readonly expiresAt: string;
  readonly deadline: bigint;
  readonly permit?: Permit;
  readonly signal?: AbortSignal;
};

export const make = Effect.fn("ConveneSessionLeases.make")(function* () {
  const clock = yield* Clock.Clock;
  const known = new Map<string, Lease>();
  // A later revision of a terminal lease must never revive it after reconnect.
  const terminal = new Set<string>();
  const forget = (id: string) => {
    known.delete(id);
    terminal.add(id);
  };
  const hasLiveLease = Effect.sync(() => {
    const now = clock.monotonicTimeNanosUnsafe();
    for (const [id, lease] of known) {
      if (lease.deadline > now && !lease.signal?.aborted) return true;
      forget(id);
    }
    return false;
  });

  const connect = Effect.fn("ConveneSessionLeases.connect")(function* <R, RWeb = never>(options: {
    readonly connectionId: string;
    readonly preauth?: Preauth;
    readonly createWeb?: Effect.Effect<ConveneWeb["Service"], never, Scope.Scope | RWeb>;
    readonly dataUrl: string;
    readonly longLease: boolean;
    readonly peerEnvironmentId?: string | undefined;
    readonly send: (frame: object) => Effect.Effect<void, Socket.SocketError>;
    readonly open: (
      control: Open,
      receivedAt: bigint,
      peerLink: boolean,
      web?: ConveneWeb["Service"],
    ) => Effect.Effect<void, never, R>;
  }) {
    const owner = yield* Effect.scope;
    const timers = yield* FiberMap.make<string, void>();
    const active = new Map<string, Scope.Closeable>();
    const webSessions = new Map<string, ConveneWeb["Service"]>();
    const streams = new Map<string, Fiber.Fiber<void>>();

    const retire = Effect.fnUntraced(function* (id: string) {
      const scope = active.get(id);
      active.delete(id);
      webSessions.delete(id);
      if (scope) yield* Scope.close(scope, Exit.void);
    }, Effect.uninterruptible);

    let synchronized = false;
    const handle = Effect.fn("ConveneSessionLeases.handle")(function* (value: unknown) {
      if (options.preauth?.sync(value, options.connectionId)) {
        synchronized = true;
        return;
      }
      const parsed = decode(value);
      if (Option.isNone(parsed) || parsed.value.CONNECTION_ID !== options.connectionId) return;
      const frame = parsed.value;
      if (frame.TYPE === "CANCEL_DATA_CHANNEL") {
        const fiber = streams.get(frame.REQUEST_ID);
        if (fiber) yield* Fiber.interrupt(fiber).pipe(Effect.forkIn(owner));
        return;
      }
      const id = frame.LEASE_ID;
      const prior = known.get(id);
      const now = clock.monotonicTimeNanosUnsafe();
      if (frame.TYPE === "OPEN_DATA_CHANNEL") {
        const scope = active.get(id);
        if (
          !scope ||
          !prior ||
          prior.deadline <= now ||
          prior.signal?.aborted ||
          prior.session !== frame.REMOTE_SESSION_ID ||
          (prior.source !== undefined && frame.KIND !== "HTTP") ||
          new URL(frame.DATA_URL).href !== options.dataUrl ||
          streams.has(frame.REQUEST_ID)
        ) {
          if (frame.REPORT_THRESHOLD_MS !== undefined) {
            yield* options.send({
              TYPE: "DATA_CHANNEL_RESULT",
              REQUEST_ID: frame.REQUEST_ID,
              CONNECTION_ID: options.connectionId,
              OUTCOME: "failed",
              STAGE: "token",
              ELAPSED_MS: 0,
              ERROR_CODE: "INVALID_PARAMS",
              TIMINGS_MS: {},
            } satisfies typeof ConveneDataResult.Type);
          }
          return;
        }
        const fiber = yield* options
          .open(
            frame,
            clock.currentTimeNanosUnsafe(),
            prior.source !== undefined,
            webSessions.get(id),
          )
          .pipe(
            Effect.ensuring(Effect.sync(() => streams.delete(frame.REQUEST_ID))),
            Effect.withTracerEnabled(false),
            Effect.forkIn(scope),
          );
        streams.set(frame.REQUEST_ID, fiber);
        return;
      }
      if (terminal.has(id) || (prior && frame.REVISION < prior.revision)) {
        if (terminal.has(id) && frame.TYPE === "LEASE_UPSERT" && frame.PREAUTH)
          yield* options.send({
            TYPE: "LEASE_ACK",
            CONNECTION_ID: options.connectionId,
            LEASE_ID: id,
            REVISION: frame.REVISION,
            PREAUTH_DENIED: true,
          });
        return;
      }
      if (frame.TYPE === "LEASE_REVOKE") {
        forget(id);
        yield* retire(id).pipe(Effect.forkIn(owner, { startImmediately: true }));
        yield* FiberMap.remove(timers, id).pipe(Effect.forkIn(owner));
        return;
      }

      const expiresAt = Date.parse(frame.EXPIRES_AT);
      const accepted =
        frame.PREAUTH && synchronized && !frame.ACCESS
          ? prior?.permit
            ? options.preauth?.renew(
                frame.PREAUTH,
                frame.REMOTE_SESSION_ID,
                Math.floor(clock.currentTimeMillisUnsafe() / 1000),
                "CLOUD",
                prior.permit,
              )
            : options.preauth?.accept(
                frame.PREAUTH,
                frame.REMOTE_SESSION_ID,
                Math.floor(clock.currentTimeMillisUnsafe() / 1000),
                { connection_id: options.connectionId },
              )
          : undefined;
      if (
        (frame.PREAUTH &&
          (!accepted ||
            expiresAt > accepted.expiry ||
            (prior &&
              (prior.deadline <= now ||
                prior.signal?.aborted ||
                expiresAt < Date.parse(prior.expiresAt) ||
                expiresAt !== accepted.expiry ||
                prior.session !== frame.REMOTE_SESSION_ID)))) ||
        (prior && prior.permit?.grant_id !== accepted?.grantId)
      ) {
        yield* options.send({
          TYPE: "LEASE_ACK",
          CONNECTION_ID: options.connectionId,
          LEASE_ID: id,
          REVISION: frame.REVISION,
          PREAUTH_DENIED: true,
        });
        return;
      }
      if (
        (frame.ACCESS !== undefined) !== (frame.SOURCE_RUNNER_ID !== undefined) ||
        (frame.ACCESS !== undefined) !== (frame.ENVIRONMENT_ID !== undefined) ||
        (frame.ACCESS && frame.ENVIRONMENT_ID !== options.peerEnvironmentId) ||
        (prior && prior.source !== frame.SOURCE_RUNNER_ID) ||
        !Number.isFinite(expiresAt) ||
        (prior && (prior.session !== frame.REMOTE_SESSION_ID || prior.deadline <= now))
      )
        return;
      const duplicate = prior?.revision === frame.REVISION;
      if (duplicate && frame.EXPIRES_AT !== prior.expiresAt) return;
      const limit = options.longLease ? (accepted ? 259_200_000 : 43_200_000) : 900_000;
      const remaining = Math.min(limit, expiresAt - clock.currentTimeMillisUnsafe());
      const lease = duplicate
        ? prior
        : {
            ...(accepted ? { permit: accepted.permit, signal: accepted.signal } : {}),
            session: frame.REMOTE_SESSION_ID,
            source: frame.SOURCE_RUNNER_ID,
            revision: frame.REVISION,
            expiresAt: frame.EXPIRES_AT,
            deadline: now + Duration.toNanosUnsafe(Duration.millis(Math.max(0, remaining))),
          };
      if (duplicate && active.has(id) && !accepted) return;
      if (lease.deadline <= now) {
        forget(id);
        yield* retire(id).pipe(Effect.forkIn(owner, { startImmediately: true }));
        return;
      }
      if (!active.has(id)) active.set(id, yield* Scope.fork(owner, "parallel"));
      if (accepted && options.createWeb) {
        const web =
          webSessions.get(id) ??
          (yield* options.createWeb.pipe(Effect.provideService(Scope.Scope, active.get(id)!)));
        if (!(yield* web.extendUntil(expiresAt)) || accepted.signal.aborted || terminal.has(id)) {
          forget(id);
          yield* retire(id);
          return yield* options.send({
            TYPE: "LEASE_ACK",
            CONNECTION_ID: options.connectionId,
            LEASE_ID: id,
            REVISION: frame.REVISION,
            PREAUTH_DENIED: true,
          });
        }
        webSessions.set(id, web);
      }
      known.set(id, lease);
      const cutoff = Effect.sleep(
        Duration.nanos(lease.deadline - clock.monotonicTimeNanosUnsafe()),
      );
      const signal = lease.signal;
      const untilClosed = signal
        ? Effect.raceFirst(
            cutoff,
            Effect.callback<void>((resume) => {
              const revoke = () => resume(Effect.void);
              if (signal.aborted) return revoke();
              signal.addEventListener("abort", revoke, { once: true });
              return Effect.sync(() => signal.removeEventListener("abort", revoke));
            }),
          )
        : cutoff;
      yield* FiberMap.run(
        timers,
        id,
        Effect.suspend(() =>
          untilClosed.pipe(
            Effect.andThen(
              Effect.suspend(() => {
                if (known.get(id) === lease) forget(id);
                return terminal.has(id) ? retire(id) : Effect.void;
              }),
            ),
          ),
        ),
      );
      yield* options.send({
        TYPE: "LEASE_ACK",
        CONNECTION_ID: options.connectionId,
        LEASE_ID: id,
        REVISION: lease.revision,
        ...(accepted ? { TARGET_PROOF: accepted.sign() } : {}),
      });
    });
    return handle;
  });
  return { connect, hasLiveLease };
});
