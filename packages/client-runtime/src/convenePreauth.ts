import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  installationSigner,
  sameKey,
  sameBinding,
  verifyPermit,
  verifySessionProof,
  type Permit,
  type Authorization,
} from "@t3tools/shared/convenePreauth";
import * as Schema from "effect/Schema";
import { Runner, type ConveneRunner } from "./conveneComputerDirectory.ts";

type Source = {
  base: string;
  deviceId: string;
  userId: string | undefined;
  access: Permit["access"];
  secret: string;
};
export type { Authorization };
export const Directory = Schema.Struct({ secret: Schema.String, runners: Schema.Array(Runner) });
export type Directory = typeof Directory.Type;
export function updateDirectory(
  previous: Directory | undefined,
  runners: readonly ConveneRunner[],
  key: () => string,
): Directory | undefined {
  if (!previous && !runners.some((r) => r.preauth !== undefined || r.preauth_status !== undefined))
    return;
  return {
    secret: previous?.secret ?? key(),
    runners: runners.map((runner) =>
      runner.preauth === undefined
        ? { ...runner, preauth: null, preauth_status: "NOT_READY" as const }
        : runner,
    ),
  };
}
export function findAuthorization(
  source: Omit<Source, "secret">,
  directory: Directory,
  runnerId: string,
  now: number,
  expected?: string,
) {
  const runner = directory.runners.find((entry) => entry.runner_id === runnerId);
  if (!runner) throw new Error("Convene computer removed");
  return authorization({ ...source, secret: directory.secret }, runner, now, expected);
}

export function authorization(
  source: Source,
  runner: ConveneRunner,
  now: number,
  expectedEnvironmentId?: string,
): Authorization {
  const certificate = runner.preauth;
  if (!certificate) throw new Error("Convene authorization required");
  const signer = installationSigner(source.secret);
  const permit = verifyPermit(
    certificate.permit,
    certificate.issuer_jwk,
    source.base,
    runner.runner_id,
    now,
  );
  if (
    permit.access !== source.access ||
    permit.device_id !== source.deviceId ||
    source.userId !== permit.owner_user_id ||
    !sameKey(permit.source_jwk, signer.jwk) ||
    (expectedEnvironmentId !== undefined && expectedEnvironmentId !== permit.environment_id)
  )
    throw new Error("Convene authorization changed");
  return { permit, token: certificate.permit, signer };
}

export function grantRequest(
  directory: Directory,
  device_id: string,
  runner_id: string,
  iat: number,
) {
  const runner = directory.runners.find((item) => item.runner_id === runner_id);
  if (runner?.preauth !== null || runner.preauth_status !== "READY")
    throw new Error("Computer is not ready for authorization.");
  const signer = installationSigner(directory.secret);
  return { proof: signer.sign({ kind: "grant", device_id, runner_id, jwk: signer.jwk, iat }) };
}

const uuid = Schema.String.check(Schema.isUUID());
const challenge = Schema.decodeUnknownSync(
  Schema.Struct({ nonce: Schema.NonEmptyString, session_id: uuid, connection_id: uuid }),
);
const opened = Schema.decodeUnknownSync(
  Schema.Struct({
    session_id: uuid,
    runner_id: uuid,
    transport: Schema.Literal("CLOUD"),
    strict_cloud: Schema.Literal(true),
    no_heartbeat: Schema.Literal(true),
    http_base_url: Schema.String,
    activation_url: Schema.String,
    activation_token: Schema.NonEmptyString,
    expires_at: Schema.NonEmptyString,
    target_proof: Schema.NonEmptyString,
    access_token: Schema.optionalKey(Schema.Null),
  }),
);
const activated = Schema.decodeUnknownSync(Schema.Struct({ access_token: Schema.NonEmptyString }));

export async function openAuthorizedCloud(
  auth: Authorization,
  post: (url: string, body: object, token?: string) => Promise<unknown>,
  current: () => boolean,
  now: () => number,
) {
  const { permit, signer, token } = auth;
  const root = permit.relay_url + "/_convene/preauth";
  const check = () => {
    if (!current() || !permit.routes.includes("CLOUD") || permit.exp <= now())
      throw new Error("Convene grant ended");
  };
  check();
  const binding = challenge(await post(root + "/challenge", { permit: token }));
  check();
  const proof = signer.sign({ kind: "open", grant_id: permit.grant_id, ...binding, iat: now() });
  const session = opened(await post(root + "/open", { permit: token, proof }));
  check();
  verifySessionProof(session.target_proof, permit, { kind: "accept", ...binding }, now());
  const path =
    permit.relay_url + "/clients/" + permit.runner_id + "/_sessions/" + binding.session_id + "/";
  const kind = permit.access === "DESKTOP" ? "desktop" : "mobile";
  const deadline = Date.parse(session.expires_at);
  if (
    session.session_id !== binding.session_id ||
    session.runner_id !== permit.runner_id ||
    session.http_base_url !== path ||
    session.activation_url !== path + "_session/" + kind ||
    !(deadline > now() * 1000) ||
    deadline > permit.exp * 1000
  )
    throw new Error("Invalid Convene relay session");
  const { access_token } = activated(
    await post(session.activation_url, { handoff: session.activation_token }),
  );
  const close = async () => {
    await post(root + "/close", { session_id: session.session_id }, access_token);
  };
  if (
    !current() ||
    deadline <= now() * 1000 ||
    !access_token.startsWith(kind === "mobile" ? "convene-mobile-" : "convene-desktop-session-")
  ) {
    await close().catch(() => {});
    throw new Error("Convene activation rejected");
  }
  return {
    session_id: session.session_id,
    http_base_url: path,
    access_token,
    transport: session.transport,
    expires_at: session.expires_at,
    close,
    environmentId: EnvironmentId.make(permit.environment_id),
  };
}

const renewed = Schema.decodeUnknownSync(
  Schema.Struct({
    session_id: uuid,
    expires_at: Schema.String,
    target_proof: Schema.NonEmptyString,
  }),
);
const day = 86_400_000;
type ActivePermit = {
  permit: Permit;
  sessionId: string;
  expiresAt: number;
  transport: "CLOUD" | "P2P";
  relayToken?: string;
};
export type PermitRenewal = ReturnType<typeof permitRenewal>;

// One active connection owns its deadline. A new list entry alone never advances it.
export function permitRenewal(active: ActivePermit) {
  let { permit, expiresAt } = active;
  const { sessionId: session_id, transport } = active;
  let retryAt = 0;
  let failures = 0;
  let inFlight: Promise<boolean> | undefined;
  let stopped = false;
  const windowStart = () =>
    expiresAt - Math.min(day, Math.floor(((permit.exp - permit.iat) * 1000) / 3));
  const next = () => Math.max(retryAt, expiresAt - day);
  const due = (now: number) => !stopped && now < expiresAt && now >= next();
  function defer(now: number, random: number) {
    if (!due(now)) return;
    const remaining = expiresAt - now;
    const minutes = [1, 5, 15, 30][failures++] ?? 60;
    const wait = Math.min(minutes * 60_000, Math.max(60_000, remaining / 3));
    retryAt = Math.min(expiresAt, now + Math.min(3_600_000, wait * (1 + random * 0.1)));
  }
  const stop = () => {
    stopped = true;
    return false;
  };
  function check(
    auth: Authorization,
    deviceToken: string,
    post: (url: string, body: object, bearer: string) => Promise<unknown>,
    current: () => boolean,
    apply: (until: number) => boolean | Promise<boolean>,
    now: () => number,
    random: () => number,
  ) {
    const fresh = auth.permit;
    if (
      fresh.exp < permit.exp ||
      !sameBinding(permit, fresh) ||
      !fresh.routes.includes(transport) ||
      stopped
    )
      return Promise.resolve(stop());
    const start = now();
    if (start >= expiresAt) return Promise.resolve(stop());
    if (inFlight) return inFlight;
    if (retryAt === expiresAt && !failures && fresh.exp * 1000 > expiresAt) retryAt = 0;
    if (!due(start) || fresh.exp * 1000 <= expiresAt) {
      // A device deadline can prevent the issuer from extending this grant.
      if (due(start) && fresh.exp * 1000 === expiresAt)
        retryAt = windowStart() > start ? windowStart() : expiresAt;
      return Promise.resolve(true);
    }
    if (!current()) return Promise.resolve(stop());
    const cloud = transport === "CLOUD";
    const root = cloud
      ? permit.relay_url + "/_convene/preauth"
      : permit.iss + "/api/v1/" + permit.access.toLowerCase() + "/p2p";
    const bearer = cloud ? active.relayToken : deviceToken;
    if (!bearer) {
      defer(start, random());
      return Promise.resolve(true);
    }
    const binding = { session_id, grant_id: permit.grant_id, exp: fresh.exp };
    const proof = auth.signer.sign({ ...binding, kind: "renew", iat: Math.floor(start / 1000) });
    inFlight = (async () => {
      let data;
      try {
        data = await post(root + "/renew", { session_id, permit: auth.token, proof }, bearer);
      } catch (error) {
        const status =
          typeof error === "object" && error !== null && "status" in error
            ? error.status
            : undefined;
        if (
          typeof status === "number" &&
          status >= 400 &&
          status < 500 &&
          status !== 408 &&
          status !== 429
        )
          return stop();
        defer(now(), random());
        return !stopped && current() && now() < expiresAt;
      }
      try {
        const reply = renewed(data);
        const until = Date.parse(reply.expires_at);
        verifySessionProof(
          reply.target_proof,
          fresh,
          { kind: "renewed", session_id, exp: fresh.exp },
          Math.floor(now() / 1000),
        );
        if (
          stopped ||
          !current() ||
          now() >= expiresAt ||
          reply.session_id !== session_id ||
          until !== fresh.exp * 1000 ||
          !(await apply(until)) ||
          !current() ||
          stopped
        )
          return stop();
        permit = fresh;
        expiresAt = until;
        failures = 0;
        retryAt = windowStart();
        return true;
      } catch {
        return stop();
      }
    })().finally(() => {
      inFlight = undefined;
    });
    return inFlight;
  }
  return {
    due,
    defer,
    check,
    stop,
    get expiresAt() {
      return expiresAt;
    },
    wakeAt: (now: number) =>
      stopped || now >= expiresAt || inFlight || next() >= expiresAt ? Infinity : next(),
  };
}

export function permitTimer(wake: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  function clear() {
    clearTimeout(timer);
    timer = undefined;
  }
  function arm(sessions: Iterable<{ renewal?: PermitRenewal }>, now: number) {
    clear();
    let earliest = Infinity;
    for (const { renewal } of sessions)
      if (renewal) earliest = Math.min(earliest, renewal.wakeAt(now));
    // oxlint-disable-next-line effecttsgo/global-timers -- Expo and Electron share this one-shot timer outside an Effect fiber.
    if (Number.isFinite(earliest)) timer = setTimeout(wake, Math.max(0, earliest - now));
  }
  return { clear, arm };
}
