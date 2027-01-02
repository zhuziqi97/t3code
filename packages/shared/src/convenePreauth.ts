import { ConvenePermit } from "@t3tools/contracts/convene";
import { p256 } from "@noble/curves/nist";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { DpopPublicJwk } from "./dpopCommon.ts";

export type Permit = typeof ConvenePermit.Type;
export type Signer = { readonly jwk: DpopPublicJwk; readonly sign: (claims: object) => string };
const bytes = (s: string) => Result.getOrThrow(Base64Url.decode(s));
const encode = (data: object) => Base64Url.encode(new TextEncoder().encode(JSON.stringify(data)));
const header = encode({ alg: "ES256" });
const isHeader = Schema.is(Schema.Struct({ alg: Schema.Literal("ES256") }));
const input = (s: string) => new TextEncoder().encode(s);

export function installationSigner(secret: string): Signer {
  const privateKey = bytes(secret);
  const point = p256.getPublicKey(privateKey, false);
  return {
    jwk: {
      kty: "EC",
      crv: "P-256",
      x: Base64Url.encode(point.slice(1, 33)),
      y: Base64Url.encode(point.slice(33)),
    },
    sign(claims) {
      const body = header + "." + encode(claims);
      return (
        body +
        "." +
        Base64Url.encode(p256.sign(input(body), privateKey, { prehash: true }).toCompactRawBytes())
      );
    },
  };
}

export function sameKey(a: DpopPublicJwk, b: DpopPublicJwk) {
  return a.x === b.x && a.y === b.y;
}

export function verifySignature(token: string, jwk: DpopPublicJwk): unknown {
  const [head, body, signature, ...extra] = token.split(".");
  if (
    !head ||
    !body ||
    !signature ||
    extra.length ||
    !isHeader(JSON.parse(new TextDecoder().decode(bytes(head))))
  )
    throw new Error("Invalid Convene proof");
  const point = Uint8Array.of(4, ...bytes(jwk.x), ...bytes(jwk.y));
  if (
    !p256.verify(bytes(signature), input(head + "." + body), point, {
      prehash: true,
      lowS: false,
      format: "compact",
    })
  )
    throw new Error("Invalid Convene signature");
  return JSON.parse(new TextDecoder().decode(bytes(body))) as unknown;
}

const decodePermit = Schema.decodeUnknownSync(ConvenePermit);
export function verifyPermit(
  token: string,
  key: DpopPublicJwk,
  issuer: string,
  runnerId: string,
  now: number,
): Permit {
  const permit = decodePermit(verifySignature(token, key));
  const url = new URL(permit.relay_url);
  if (
    permit.iss !== issuer ||
    permit.runner_id !== runnerId ||
    permit.iat > now + 60 ||
    permit.exp <= now ||
    permit.exp <= permit.iat ||
    permit.exp - permit.iat > 259200 ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.protocol !== "https:" ||
    permit.relay_url.endsWith("/")
  )
    throw new Error("Invalid or expired Convene permit");
  return permit;
}

const decodeProof = Schema.decodeUnknownSync(
  Schema.Struct({
    kind: Schema.Literals(["open", "accept", "offer", "answer", "renew", "renewed"]),
    grant_id: Schema.String,
    session_id: Schema.String,
    iat: Schema.Int,
    exp: Schema.optionalKey(Schema.Int),
    nonce: Schema.optionalKey(Schema.NonEmptyString),
    connection_id: Schema.optionalKey(Schema.NonEmptyString),
    sdp: Schema.optionalKey(Schema.NonEmptyString),
  }),
);
export function verifySessionProof(
  token: string,
  permit: Permit,
  expected: {
    kind: "open" | "accept" | "answer" | "offer" | "renew" | "renewed";
    exp?: number;
    session_id: string;
    connection_id?: string;
    nonce?: string;
    sdp?: string;
  },
  now: number,
) {
  const source = expected.kind === "open" || expected.kind === "offer" || expected.kind === "renew";
  const data = decodeProof(verifySignature(token, source ? permit.source_jwk : permit.target_jwk));
  if (
    data.kind !== expected.kind ||
    data.exp !== expected.exp ||
    data.grant_id !== permit.grant_id ||
    data.session_id !== expected.session_id ||
    data.connection_id !== expected.connection_id ||
    data.sdp !== expected.sdp ||
    (expected.kind === "open" ? !data.nonce : data.nonce !== expected.nonce) ||
    Math.abs(data.iat - now) > 60 ||
    permit.exp <= now
  )
    throw new Error("Convene session proof mismatch");
  return data;
}

export type Authorization = { permit: Permit; token: string; signer: Signer };
export function peerProof(auth: Authorization, session_id: string, sdp: string, iat: number) {
  if (!auth.permit.routes.includes("P2P") || auth.permit.exp <= iat)
    throw new Error("Convene direct connection not authorized");
  return {
    permit: auth.token,
    proof: auth.signer.sign({
      kind: "offer",
      grant_id: auth.permit.grant_id,
      session_id,
      sdp,
      iat,
    }),
  };
}

export function verifyAnswer(
  auth: Authorization,
  session_id: string,
  sdp: string,
  proof: unknown,
  now: number,
) {
  if (typeof proof !== "string") throw new Error("Missing target proof");
  verifySessionProof(proof, auth.permit, { kind: "answer", session_id, sdp }, now);
}

export function sameBinding(a: Permit, b: Permit) {
  return (
    a.iss === b.iss &&
    a.access === b.access &&
    a.owner_user_id === b.owner_user_id &&
    a.device_id === b.device_id &&
    a.grant_id === b.grant_id &&
    a.runner_id === b.runner_id &&
    a.environment_id === b.environment_id &&
    a.relay_url === b.relay_url &&
    sameKey(a.source_jwk, b.source_jwk) &&
    sameKey(a.target_jwk, b.target_jwk)
  );
}
