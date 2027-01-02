import {
  ConvenePreauthSync,
  type ConvenePreauthProof,
  type ConvenePreauthRegistration,
} from "@t3tools/contracts/convene";
import {
  installationSigner,
  sameKey,
  sameBinding,
  type Permit,
  verifyPermit,
  verifySessionProof,
  type Signer,
} from "@t3tools/shared/convenePreauth";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";

const decodeSync = Schema.decodeUnknownOption(ConvenePreauthSync);

type Authority = typeof ConvenePreauthRegistration.Type;
export type Accepted = {
  permit: Permit;
  grantId: string;
  expiry: number;
  signal: AbortSignal;
  sign: (answer?: string) => string;
};

// P and R share the same revision space. A late relay snapshot must not undo a direct revocation.
export function makePreauth(runnerId: string, environmentId: string) {
  let identity: { authority: Authority; signer: Signer } | undefined;
  let revision = -1;
  let syncing = false;
  const grants = new Map<string, AbortController>();
  function apply(next: number, ids: readonly string[], registration = false) {
    if (next < revision) return;
    const valid = new Set(ids);
    for (const [id, controller] of grants)
      if (!valid.has(id)) {
        controller.abort();
        grants.delete(id);
      }
    // A new registration may rotate the issuer without changing the grant revision.
    if (next > revision || registration)
      for (const id of valid) if (!grants.has(id)) grants.set(id, new AbortController());
    revision = next;
  }
  return {
    hasGrants: () => !!identity && !syncing && grants.size > 0,
    begin() {
      syncing = true;
    },
    disable() {
      syncing = true;
      identity = undefined;
      for (const controller of grants.values()) controller.abort();
      grants.clear();
    },
    register(secret: string, authority: Authority) {
      if (authority.runner_id !== runnerId) throw new Error("Convene registration mismatch");
      if (
        identity &&
        (identity.authority.issuer !== authority.issuer ||
          !sameKey(identity.authority.issuer_jwk, authority.issuer_jwk))
      )
        this.disable();
      apply(authority.revision, authority.grant_ids, !identity);
      identity = { authority, signer: installationSigner(secret) };
      syncing = false;
    },
    sync(frame: unknown, connectionId: string) {
      const parsed = decodeSync(frame);
      if (Option.isNone(parsed) || parsed.value.CONNECTION_ID !== connectionId) return false;
      apply(parsed.value.REVISION, parsed.value.GRANT_IDS);
      return true;
    },
    renew(
      auth: typeof ConvenePreauthProof.Type,
      session_id: string,
      now: number,
      route: "CLOUD" | "P2P",
      prior: Permit,
    ): Accepted | undefined {
      if (!identity || syncing || prior.exp <= now) return;
      const { authority, signer } = identity;
      try {
        const permit = verifyPermit(
          auth.permit,
          authority.issuer_jwk,
          authority.issuer,
          runnerId,
          now,
        );
        const active = grants.get(permit.grant_id);
        if (
          !active ||
          !sameBinding(permit, prior) ||
          !sameKey(permit.target_jwk, signer.jwk) ||
          !permit.routes.includes(route) ||
          permit.exp < prior.exp
        )
          return;
        const binding = { session_id, exp: permit.exp };
        verifySessionProof(auth.proof, permit, { kind: "renew", ...binding }, now);
        return {
          permit,
          grantId: permit.grant_id,
          expiry: permit.exp * 1000,
          signal: active.signal,
          sign: () =>
            signer.sign({ kind: "renewed", grant_id: permit.grant_id, ...binding, iat: now }),
        };
      } catch {
        return;
      }
    },
    accept(
      auth: typeof ConvenePreauthProof.Type,
      session_id: string,
      now: number,
      route: { connection_id: string } | { sdp: string },
    ): Accepted | undefined {
      if (!identity || syncing) return;
      const { authority, signer } = identity;
      try {
        const permit = verifyPermit(
          auth.permit,
          authority.issuer_jwk,
          authority.issuer,
          runnerId,
          now,
        );
        const active = grants.get(permit.grant_id);
        const cloud = "connection_id" in route;
        if (
          !active ||
          permit.environment_id !== environmentId ||
          !sameKey(permit.target_jwk, signer.jwk) ||
          !permit.routes.includes(cloud ? "CLOUD" : "P2P")
        )
          return;
        const request = verifySessionProof(
          auth.proof,
          permit,
          { kind: cloud ? "open" : "offer", session_id, ...route },
          now,
        );
        return {
          permit,
          grantId: permit.grant_id,
          expiry: permit.exp * 1000,
          signal: active.signal,
          sign: (sdp?: string) =>
            signer.sign({
              kind: cloud ? "accept" : "answer",
              grant_id: permit.grant_id,
              session_id,
              iat: now,
              ...(cloud ? { connection_id: route.connection_id, nonce: request.nonce } : { sdp }),
            }),
        };
      } catch {
        return;
      }
    },
  };
}
export type Preauth = ReturnType<typeof makePreauth>;
