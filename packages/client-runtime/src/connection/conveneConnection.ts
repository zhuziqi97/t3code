import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";

import type { EnvironmentConnectionLease } from "./driver.ts";
import { environmentMismatchError } from "./errors.ts";
import type { ConnectionAttemptError } from "./model.ts";

interface Candidate {
  readonly environmentId: EnvironmentId;
  readonly connect: Effect.Effect<EnvironmentConnectionLease, ConnectionAttemptError, Scope.Scope>;
}

function canSwitch(error: ConnectionAttemptError) {
  if (error._tag === "ConnectionBlockedError" || error.httpStatus !== undefined) return false;
  if (error.reason === "network" || error.reason === "timeout") {
    if (error.failureCause === undefined) return true;
  } else if (error.reason !== "endpoint-unavailable" && error.reason !== "transport") {
    return false;
  }
  // A generic WebSocket failure can hide an HTTP upgrade refusal.
  return (
    error.failureCause === "dns" ||
    error.failureCause === "timeout" ||
    error.failureCause === "origin_unreachable" ||
    error.failureCause === "refused"
  );
}

/**
 * Both adapters must already verify the peer and own their own credentials. Only a
 * confirmed TXY session qualifies here; a Convene URL can also point at PLATFORM.
 * The supervisor owns disconnects after acquisition. Never wrap a business operation.
 */
export const connectDirectOrTxy = Effect.fn("ConnectionDriver.connectDirectOrTxy")(
  function* (input: { readonly direct: Candidate; readonly txy: Candidate }) {
    const { direct, txy } = input;
    if (direct.environmentId !== txy.environmentId) {
      return yield* environmentMismatchError({
        expected: direct.environmentId,
        actual: txy.environmentId,
      });
    }
    const parent = yield* Scope.Scope;
    const open = Effect.fnUntraced(function* (candidate: Candidate) {
      const scope = yield* Scope.fork(parent);
      return yield* candidate.connect.pipe(
        Effect.tap(({ prepared }) =>
          prepared.environmentId === candidate.environmentId
            ? Effect.void
            : Effect.fail(
                environmentMismatchError({
                  expected: candidate.environmentId,
                  actual: prepared.environmentId,
                }),
              ),
        ),
        Scope.provide(scope),
        Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
      );
    });
    return yield* open(direct).pipe(Effect.catchIf(canSwitch, () => open(txy)));
  },
);
