import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import { connectDirectOrTxy } from "./conveneConnection.ts";
import type { EnvironmentConnectionLease } from "./driver.ts";
import { ConnectionBlockedError, ConnectionTransientError } from "./model.ts";

const home = EnvironmentId.make("home");
const office = EnvironmentId.make("office");
const timeout = new ConnectionTransientError({ reason: "timeout", detail: "dial" });
const lease = (environmentId = home) =>
  ({
    prepared: { environmentId },
    session: { closed: Effect.fail(timeout) },
  }) as EnvironmentConnectionLease;
const unexpected = { environmentId: home, connect: Effect.die("unexpected dial") };

describe("connectDirectOrTxy", () => {
  it.effect("surfaces TXY revocation instead of retrying the earlier direct failure", () =>
    Effect.gen(function* () {
      const revoked = new ConnectionBlockedError({
        reason: "authentication",
        failureCause: "session_revoked",
        detail: "revoked",
      });
      const failure = yield* Effect.flip(
        connectDirectOrTxy({
          direct: {
            environmentId: home,
            connect: Effect.fail(
              new ConnectionTransientError({
                reason: "transport",
                failureCause: "dns",
                detail: "lookup failed",
              }),
            ),
          },
          txy: { environmentId: home, connect: Effect.fail(revoked) },
        }),
      );
      expect(failure).toBe(revoked);
    }),
  );

  it.effect("closes a failed direct attempt before TXY and keeps the winner scoped", () =>
    Effect.gen(function* () {
      const events: string[] = [];
      const record = (event: string) =>
        Effect.sync(() => {
          events.push(event);
        });
      const winner = lease();
      yield* Effect.scoped(
        Effect.gen(function* () {
          const connected = yield* connectDirectOrTxy({
            direct: {
              environmentId: home,
              connect: Effect.acquireRelease(record("direct"), () => record("close direct")).pipe(
                Effect.andThen(Effect.fail(timeout)),
              ),
            },
            txy: {
              environmentId: home,
              connect: Effect.acquireRelease(record("TXY"), () => record("close TXY")).pipe(
                Effect.as(winner),
              ),
            },
          });
          expect(connected).toBe(winner);
          expect(events).toEqual(["direct", "close direct", "TXY"]);
        }),
      );
      expect(events.at(-1)).toBe("close TXY");
    }),
  );

  it.effect(
    "does not bypass denial, revocation, pending approval or ambiguous upgrade failures",
    () =>
      Effect.gen(function* () {
        for (const error of [
          new ConnectionBlockedError({ reason: "permission", detail: "denied" }),
          new ConnectionBlockedError({
            reason: "authentication",
            failureCause: "session_revoked",
            detail: "revoked",
          }),
          new ConnectionTransientError({ reason: "approval-pending", detail: "wait" }),
          new ConnectionTransientError({ reason: "transport", detail: "upgrade failed" }),
          new ConnectionTransientError({ reason: "network", httpStatus: 403, detail: "forbidden" }),
        ]) {
          expect(
            yield* Effect.flip(
              connectDirectOrTxy({
                direct: { environmentId: home, connect: Effect.fail(error) },
                txy: unexpected,
              }),
            ),
          ).toBe(error);
        }
      }),
  );

  it.effect(
    "rejects mismatched candidates before dialing and a mismatched peer after dialing",
    () =>
      Effect.gen(function* () {
        const mismatch = yield* Effect.flip(
          connectDirectOrTxy({
            direct: unexpected,
            txy: { ...unexpected, environmentId: office },
          }),
        );
        expect(mismatch.reason).toBe("configuration");
        const peer = yield* Effect.flip(
          connectDirectOrTxy({
            direct: { environmentId: home, connect: Effect.succeed(lease(office)) },
            txy: unexpected,
          }),
        );
        expect(peer.reason).toBe("configuration");
      }),
  );

  it.effect("preserves cancellation and leaves post-connect loss to the supervisor", () =>
    Effect.gen(function* () {
      const cancelled = yield* Effect.exit(
        connectDirectOrTxy({
          direct: { environmentId: home, connect: Effect.interrupt },
          txy: unexpected,
        }),
      );
      expect(Exit.hasInterrupts(cancelled)).toBe(true);
      const connected = yield* connectDirectOrTxy({
        direct: { environmentId: home, connect: Effect.succeed(lease()) },
        txy: unexpected,
      });
      expect(yield* Effect.flip(connected.session.closed)).toBe(timeout);
    }),
  );
});
