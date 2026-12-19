import * as Schema from "effect/Schema";
import { fetchConvene } from "./conveneAccountApi";

const PushStatus = Schema.Struct({
  provider: Schema.NullOr(Schema.Literals(["timpush", "apns", "centrifugo"])),
  binding: Schema.Literals(["bound", "unbound"]),
  disabled_kinds: Schema.Array(Schema.String),
  provider_configured: Schema.NullOr(Schema.Boolean),
  last_registration_at: Schema.NullOr(Schema.String),
  last_delivery: Schema.Struct({
    status: Schema.String,
    at: Schema.NullOr(Schema.String),
  }),
});

export type ConvenePushStatus = typeof PushStatus.Type;
const decodeStatus = Schema.decodeUnknownSync(PushStatus);

export async function readConvenePushStatus(base: string, token: string) {
  return decodeStatus(
    await fetchConvene<unknown>(`${base}/api/v1/mobile/push/status`, undefined, token),
  );
}
