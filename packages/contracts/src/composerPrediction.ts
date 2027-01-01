import * as Schema from "effect/Schema";
import { RunId, ThreadId } from "./baseSchemas.ts";

export const ComposerPredictionInput = Schema.Struct({
  threadId: ThreadId,
  sourceRunId: RunId,
  requestId: Schema.NonEmptyString,
  trigger: Schema.Literals(["live", "catch_up"]),
  // Intent permits explicit retries without changing the official trigger's sampling rate.
  intent: Schema.optionalKey(Schema.Literals(["auto", "manual"])),
});
export type ComposerPredictionInput = typeof ComposerPredictionInput.Type;
export const ComposerPredictionCancelInput = Schema.Struct({
  threadId: ThreadId,
  requestId: Schema.NonEmptyString,
});
export const ComposerPredictionStatus = Schema.Literals([
  "suggestion",
  "empty",
  "disabled",
  "not_selected",
  "unsupported",
  "not_idle",
  "stale",
  "cancelled",
  "error",
]);
export const ComposerPredictionReason = Schema.Literals([
  "plan_mode",
  "model_unsupported",
  "account_unsupported",
  "provider_unsupported",
]);
export type ComposerPredictionReason = typeof ComposerPredictionReason.Type;
export const ComposerPredictionResult = Schema.Struct({
  requestId: Schema.String,
  sourceRunId: RunId,
  status: ComposerPredictionStatus,
  reason: Schema.optionalKey(ComposerPredictionReason),
  text: Schema.NullOr(Schema.String),
});
export type ComposerPredictionResult = typeof ComposerPredictionResult.Type;
