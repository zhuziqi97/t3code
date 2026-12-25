import { ConnectionBlockedError } from "@t3tools/client-runtime/connection";
import type { ConveneRunner } from "@t3tools/client-runtime/convene-computer-directory";
import { isConveneHttpError } from "./conveneAccess";
import type { conveneApi } from "./conveneAccountApi";

export type PeerState = "active" | "closed" | "cancelled" | "expired" | "ice-failed";

export interface MobilePeer {
  offer(id: string, servers: readonly string[]): Promise<string>;
  connect(id: string, answer: string, deadline: number, token: string): Promise<string>;
  close(id: string): Promise<void>;
  state(id: string): PeerState;
}

export async function openMobileRoute(input: {
  runner: ConveneRunner & { readonly ice_servers?: readonly string[] };
  environmentId: string | undefined;
  api: Pick<ReturnType<typeof conveneApi>, "offer" | "cancel" | "openStrictCloud">;
  token: string;
  peer: MobilePeer | null;
  uuid: () => string;
  current: () => boolean;
  signal: AbortSignal;
}) {
  const { runner, environmentId, api, token, peer, signal } = input;
  const current = () => !signal.aborted && input.current();
  const cloud = () => {
    if (!current()) throw new Error("Connection cancelled");
    return api.openStrictCloud(runner.runner_id, token);
  };
  if (!peer || !environmentId || !runner.online || !runner.capabilities?.includes("P2P_V1"))
    return cloud();

  const session_id = input.uuid();
  const unavailable = Symbol();
  let offered = false;
  let installed = false;
  const closePeer = async () => {
    if (offered) void api.cancel(session_id, token).catch(() => {});
    await peer.close(session_id);
  };
  const interrupt = () => {
    void peer.close(session_id).catch(() => {});
  };
  signal.addEventListener("abort", interrupt);
  try {
    if (!current()) throw new Error("Connection cancelled");
    const sdp = await peer.offer(session_id, runner.ice_servers ?? []);
    if (!current()) throw new Error("Connection cancelled");
    offered = true;
    const answer = await api
      .offer({ runner_id: runner.runner_id, environment_id: environmentId, session_id, sdp }, token)
      .catch((error: unknown) => {
        if (
          isConveneHttpError(error) &&
          error.status === 409 &&
          error.code === "RELAY_DIRECT_UNAVAILABLE"
        )
          return unavailable;
        throw error;
      });
    if (typeof answer !== "symbol") {
      const deadline = Date.parse(answer.expires_at);
      if (
        !current() ||
        answer.session_id !== session_id ||
        typeof answer.sdp !== "string" ||
        !(deadline > Date.now())
      )
        throw new ConnectionBlockedError({ reason: "configuration", detail: "Invalid peer grant" });
      const access_token = "convene-peer-local-" + input.uuid();
      const http_base_url = await peer.connect(session_id, answer.sdp, deadline, access_token);
      if (!current() || deadline <= Date.now()) throw new Error("Peer grant ended");
      if (http_base_url !== "ice-failed") {
        if (http_base_url === "session-mismatch")
          throw new ConnectionBlockedError({
            reason: "configuration",
            detail: "Peer identity mismatch",
          });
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
          expires_at: answer.expires_at,
          closePeer,
          peerState,
        };
      }
    }
  } finally {
    signal.removeEventListener("abort", interrupt);
    if (!installed) await closePeer();
  }
  return cloud();
}
