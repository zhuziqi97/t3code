import { ConveneIntegrationError } from "@t3tools/contracts/convene";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

const TIMEOUT_NANOS = Duration.toNanosUnsafe(Duration.seconds(35));

export const make = Effect.fn("ConveneControlHeartbeat.make")(function* () {
  const clock = yield* Clock.Clock;
  const started = yield* Deferred.make<void>();
  let lastAck = 0n;
  const acknowledge = Effect.sync(() => {
    lastAck = clock.monotonicTimeNanosUnsafe();
  });
  const start = acknowledge.pipe(
    Effect.andThen(Deferred.succeed(started, undefined)),
    Effect.asVoid,
  );
  const watch = Effect.gen(function* () {
    yield* Deferred.await(started);
    while (true) {
      const remaining = TIMEOUT_NANOS - (clock.monotonicTimeNanosUnsafe() - lastAck);
      if (remaining <= 0n) {
        return yield* new ConveneIntegrationError({
          operation: "connect",
          code: "HEARTBEAT_TIMEOUT",
        });
      }
      yield* Effect.sleep(Duration.nanos(remaining));
    }
  });
  return { start, acknowledge, watch };
});
