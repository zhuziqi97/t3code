import * as Schema from "effect/Schema";
import { fetchConvene } from "./conveneAccountApi";

const Binding = Schema.Struct({
  device_id: Schema.String.check(Schema.isUUID()),
  binding_generation: Schema.String.check(Schema.isUUID()),
  url: Schema.NonEmptyString,
  credential: Schema.NonEmptyString,
  expires_at: Schema.NonEmptyString,
});
const decodeBinding = Schema.decodeUnknownSync(Binding);
export type ConveneCentrifugoGrant = typeof Binding.Type;

type BindingRequest = { readonly installation_id: string } & (
  | { readonly expected_generation?: never; readonly replace_generation?: never }
  | { readonly expected_generation: string; readonly replace_generation?: never }
  | { readonly expected_generation?: never; readonly replace_generation: string }
);

export async function bindCentrifugo(base: string, token: string, request: BindingRequest) {
  const binding = decodeBinding(
    await fetchConvene<unknown>(base + "/api/v1/mobile/push/centrifugo/binding", request, token),
  );
  const url = new URL(binding.url);
  if (
    url.protocol !== "wss:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !(Date.parse(binding.expires_at) > Date.now())
  )
    throw new Error("Invalid Convene push grant.");
  return binding;
}

export function clearCentrifugo(base: string, token: string, generation: string) {
  return fetchConvene<{ message: string }>(
    base + "/api/v1/mobile/push/centrifugo/binding?generation=" + encodeURIComponent(generation),
    undefined,
    token,
    "DELETE",
  );
}
