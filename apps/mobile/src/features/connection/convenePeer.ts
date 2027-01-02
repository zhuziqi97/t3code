import { openAuthorizedCloud, type Authorization } from "@t3tools/client-runtime/convene-preauth";
import { peerProof, verifyAnswer } from "@t3tools/shared/convenePreauth";
import * as Schema from "effect/Schema";
import { ConnectionBlockedError } from "@t3tools/client-runtime/connection";
import type { ConveneRunner } from "@t3tools/client-runtime/convene-computer-directory";
import { isConveneHttpError, type PeerState } from "./conveneAccess";
import { type conveneApi, fetchConvene } from "./conveneAccountApi";

export interface MobilePeer {
  offer(id: string, servers: readonly string[], trickle: boolean): Promise<string>;
  nextBatch(id: string): Promise<{
    candidates: readonly { candidate: string; mid: string }[];
    end: boolean;
  }>;
  confirm(id: string): void;
  connect(id: string, answer: string, deadline: number, token: string): Promise<string>;
  renew?(id: string, deadline: number): boolean;
  close(id: string): Promise<void>;
  state(id: string): PeerState;
}

type PeerApi = Pick<
  ReturnType<typeof conveneApi>,
  "offer" | "candidates" | "cancel" | "openStrictCloud"
>;

const isBlocked = Schema.is(ConnectionBlockedError);

function blocked(detail: string) {
  return new ConnectionBlockedError({ reason: "configuration", detail });
}

export async function openMobileRoute(input: {
  authorization?: Authorization;
  runner: ConveneRunner;
  environmentId: string | undefined;
  api: PeerApi;
  token: string;
  peer: MobilePeer | null;
  uuid: () => string;
  current: () => boolean;
  signal: AbortSignal;
}) {
  const { runner, environmentId, api, token, peer, signal } = input;
  const current = () => !signal.aborted && input.current();
  const auth = input.authorization;
  const now = () => Math.floor(Date.now() / 1000);
  const cloud = () => {
    if (auth)
      return openAuthorizedCloud(
        auth,
        (url, body, bearer) => fetchConvene(url, body, bearer),
        current,
        now,
      );
    if (!current()) throw new Error("Connection cancelled");
    return api
      .openStrictCloud(runner.runner_id, token, current, signal)
      .then((session) => ({ ...session, close: undefined }));
  };
  if (
    !token ||
    (auth && !auth.permit.routes.includes("P2P")) ||
    !peer ||
    !environmentId ||
    !runner.online ||
    !runner.capabilities?.includes("P2P_V1")
  )
    return cloud();

  const session_id = input.uuid();
  const connection_id = runner.capabilities.includes("P2P_TRICKLE_V1")
    ? runner.connection_id
    : null;
  const unavailable = Symbol();
  const attempt = new AbortController();
  let deadline = Infinity;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let offered = false;
  let installed = false;
  let fallback = false;
  let confirmed = !connection_id;
  const check = () => {
    if (!current() || attempt.signal.aborted || Date.now() >= deadline)
      throw blocked("Peer grant ended");
  };
  const interrupt = () => {
    attempt.abort();
    void peer.close(session_id).catch(() => {});
  };
  const closePeer = async () => {
    const cancellation = offered ? api.cancel(session_id, token) : undefined;
    await Promise.all([peer.close(session_id), cancellation]);
  };
  const upload = async (connection_id: string) => {
    for (let seq = 1; ; seq++) {
      check();
      const { candidates, end } = await peer.nextBatch(session_id);
      check();
      const ack = await api.candidates(
        { session_id, connection_id, seq, candidates, end },
        token,
        attempt.signal,
      );
      check();
      if (
        ack?.session_id !== session_id ||
        ack.connection_id !== connection_id ||
        ack.seq !== seq ||
        ack.end !== end ||
        ack.accepted !== true
      )
        throw blocked("Peer candidate confirmation mismatch");
      if (end) {
        peer.confirm(session_id);
        confirmed = true;
        return;
      }
    }
  };
  signal.addEventListener("abort", interrupt);
  try {
    check();
    const sdp = await peer.offer(session_id, runner.ice_servers ?? [], !!connection_id);
    check();
    offered = true;
    const answer = await api
      .offer(
        {
          runner_id: runner.runner_id,
          environment_id: environmentId,
          session_id,
          sdp,
          ...(auth ? { preauth: peerProof(auth, session_id, sdp, now()) } : {}),
          ...(connection_id ? { trickle: true, connection_id } : {}),
        },
        token,
        attempt.signal,
      )
      .catch((error: unknown) => {
        if (
          !connection_id &&
          isConveneHttpError(error) &&
          error.status === 409 &&
          error.code === "RELAY_DIRECT_UNAVAILABLE"
        )
          return unavailable;
        throw error;
      });
    if (typeof answer !== "symbol") {
      deadline = Date.parse(answer.expires_at);
      if (auth) {
        verifyAnswer(auth, session_id, answer.sdp, answer.target_proof, now());
        deadline = Math.min(deadline, auth.permit.exp * 1000);
      }
      if (
        answer.session_id !== session_id ||
        typeof answer.sdp !== "string" ||
        !answer.sdp ||
        !(deadline > Date.now()) ||
        (connection_id
          ? answer.trickle !== true || answer.connection_id !== connection_id
          : answer.trickle !== undefined || answer.connection_id !== undefined)
      )
        throw blocked("Invalid peer grant");
      check();
      expiry = setTimeout(interrupt, Math.min(deadline - Date.now(), 2_147_483_647));
      const access_token = "convene-peer-local-" + input.uuid();
      const connect = peer.connect(session_id, answer.sdp, deadline, access_token).then((url) => {
        check();
        if (url === "session-mismatch") throw blocked("Peer identity mismatch");
        if (url === "ice-failed" && !confirmed) throw blocked("Unconfirmed peer session");
        return url;
      });
      const [http_base_url] = await Promise.all([
        connect,
        connection_id ? upload(connection_id) : undefined,
      ]);
      check();
      if (http_base_url !== "ice-failed") {
        const peerState = () => peer.state(session_id);
        if (peerState() !== "active")
          throw new ConnectionBlockedError({
            reason: "authentication",
            detail: "Peer session ended",
          });
        installed = true;
        return {
          transport: "P2P" as const,
          http_base_url,
          access_token,
          session_id,
          expires_at: new Date(deadline).toISOString(),
          closePeer: () => closePeer().catch(() => {}),
          peerState,
        };
      }
    }
    fallback = true;
  } catch (error) {
    if (!current()) throw new Error("Peer grant ended", { cause: error });
    if (
      !offered ||
      isBlocked(error) ||
      (isConveneHttpError(error) &&
        (error.status === 401 || error.status === 403 || error.code === "P2P_REJECT"))
    )
      throw error;
    throw blocked("Peer negotiation failed");
  } finally {
    clearTimeout(expiry);
    signal.removeEventListener("abort", interrupt);
    if (!installed) {
      attempt.abort();
      await closePeer().catch(() => {
        if (fallback && current()) throw blocked("Peer cancellation not confirmed");
      });
    }
  }
  if (Date.now() >= deadline) throw blocked("Peer grant ended");
  return cloud();
}
