import { peerProof, verifyAnswer, type Authorization } from "./convenePreauth.ts";
// oxlint-disable effecttsgo/crypto-random-uuid, effecttsgo/global-date, effecttsgo/global-fetch, effecttsgo/global-timers -- Electron main and Runner use this Promise adapter outside an Effect runtime. Native timers and fetch share the session AbortSignal.
import * as NodeModule from "node:module";
import * as Schema from "effect/Schema";
import type { DataChannel, PeerConnection } from "node-datachannel";

import { gatherTrickle } from "./convenePeerIce.ts";

type Frame = string | Uint8Array;
type Kind = "HTTP" | "WS";

export function peerChannel(dc: DataChannel, signal: AbortSignal) {
  const closed = new AbortController();
  const pending: Frame[] = [];
  let bytes = 0;
  let reader: (() => void) | undefined;
  let drained: (() => void) | undefined;
  function close() {
    if (closed.signal.aborted) return;
    signal.removeEventListener("abort", close);
    closed.abort(new Error("Peer channel closed"));
    reader?.();
    drained?.();
    dc.close();
  }
  signal.addEventListener("abort", close, { once: true });
  dc.onClosed(close);
  dc.onError(close);
  dc.setBufferedAmountLowThreshold(128 * 1024);
  dc.onBufferedAmountLow(() => drained?.());
  dc.onMessage((value) => {
    const frame = value instanceof ArrayBuffer ? new Uint8Array(value) : value;
    bytes += frame.length;
    if (bytes > 32 * 1024 * 1024 || pending.length >= 4096) {
      close();
      return;
    }
    pending.push(frame);
    reader?.();
  });
  if (signal.aborted) close();
  const opened = dc.isOpen()
    ? Promise.resolve()
    : new Promise<void>((resolve) => {
        dc.onOpen(resolve);
        closed.signal.addEventListener("abort", () => resolve(), { once: true });
      });
  return {
    close,
    closed: closed.signal,
    async ready() {
      await opened;
      closed.signal.throwIfAborted();
    },
    async read() {
      if (!pending.length) {
        closed.signal.throwIfAborted();
        await new Promise<void>((resolve) => {
          reader = resolve;
        });
        reader = undefined;
      }
      const frame = pending.shift();
      if (frame === undefined) throw closed.signal.reason;
      bytes -= frame.length;
      return frame;
    },
    async write(frame: Frame) {
      closed.signal.throwIfAborted();
      if (dc.bufferedAmount() > 512 * 1024) {
        await new Promise<void>((resolve) => {
          drained = resolve;
        });
        drained = undefined;
        closed.signal.throwIfAborted();
      }
      // libdatachannel returns false when queued, not when a retry is required.
      if (typeof frame === "string") dc.sendMessage(frame);
      else dc.sendMessageBinary(frame);
    },
  };
}
export type PeerChannel = ReturnType<typeof peerChannel>;

// The single-executable CLI can only load external native packages through require.
const requirePeer = NodeModule.createRequire(import.meta.url);

let activePeers = 0;
export async function createPeer(signal: AbortSignal, iceServers: readonly string[] = []) {
  const { PeerConnection, cleanup } = requirePeer(
    "node-datachannel",
  ) as typeof import("node-datachannel");
  signal.throwIfAborted();
  const pc = new PeerConnection("convene", {
    iceServers: [...iceServers],
    maxMessageSize: 16 * 1024 * 1024,
  });
  activePeers++;
  signal.addEventListener(
    "abort",
    () => {
      pc.close();
      if (--activePeers === 0) cleanup();
    },
    { once: true },
  );
  return pc;
}

export function selectedPeerTypes(pc: PeerConnection) {
  const pair = pc.getSelectedCandidatePair();
  return pair ? { localType: pair.local.type, remoteType: pair.remote.type } : null;
}

export async function gatherPeer(pc: PeerConnection, signal: AbortSignal, start: () => void) {
  signal.throwIfAborted();
  // Unreachable STUN can outlast the Runner's 12s answer deadline. Send the
  // candidates already gathered and let ICE decide whether a route works.
  const gathered = Promise.withResolvers<void>();
  const abort = () => gathered.reject(signal.reason);
  const deadline = setTimeout(() => gathered.resolve(), 3000);
  signal.addEventListener("abort", abort, { once: true });
  try {
    pc.onGatheringStateChange((state) => {
      if (state === "complete") gathered.resolve();
    });
    start();
    await gathered.promise;
  } finally {
    clearTimeout(deadline);
    signal.removeEventListener("abort", abort);
  }
  signal.throwIfAborted();
  const sdp = pc.localDescription()?.sdp;
  if (!sdp || !/^a=candidate:\S+ \d+ udp \d+ \S+ [1-9]\d* typ (?:host|srflx|prflx)\b/imu.test(sdp))
    throw new Error("Missing local UDP candidate");
  return sdp;
}

export class ConvenePeerUnavailable extends Schema.TaggedError<ConvenePeerUnavailable>()(
  "ConvenePeerUnavailable",
  {},
) {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function peerResponseData(body: unknown) {
  return isRecord(body) && body.success === true && isRecord(body.data) ? body.data : undefined;
}

function isPeerDenial(error: unknown): error is Error & { httpStatus: 401 | 403 } {
  return (
    error instanceof Error &&
    "httpStatus" in error &&
    (error.httpStatus === 401 || error.httpStatus === 403)
  );
}

export async function openConvenePeer(input: {
  authorization?: Authorization;
  runnerId: string;
  environmentId: string;
  baseUrl: string;
  accessToken: string;
  signal: AbortSignal;
  iceServers?: readonly string[];
  trickleConnectionId?: string;
  peerLink?: { cancel: (sessionId: string, signal: AbortSignal) => Promise<Response> };
}) {
  const session_id = crypto.randomUUID();
  const connection_id = input.trickleConnectionId;
  let confirmed = connection_id === undefined;
  let expiresAt = Infinity;
  const session = new AbortController();
  const signal = session.signal;
  const endpoint =
    input.baseUrl.replace(/\/$/, "") +
    (input.peerLink ? "/api/v1/execution-runners/peer-links/" : "/api/v1/desktop/p2p/");
  const post = (path: string, body: object, abort: AbortSignal) =>
    fetch(endpoint + path, {
      method: "POST",
      redirect: "error",
      signal: abort,
      headers: {
        ...(input.peerLink ? { "Client-Protocol": "1.0" } : {}),
        "content-type": "application/json",
        authorization: "Bearer " + input.accessToken,
      },
      body: JSON.stringify({ session_id, ...body }),
    });
  let offered = false;
  let cancellation: Promise<Response | undefined> | undefined;
  let offerTimedOut = false;
  let unavailable = false;
  let timer: ReturnType<typeof setTimeout>;
  function close() {
    if (signal.aborted) return;
    clearTimeout(timer);
    input.signal.removeEventListener("abort", close);
    session.abort();
    if (offered)
      cancellation = (
        input.peerLink
          ? input.peerLink.cancel(session_id, AbortSignal.timeout(5000))
          : post("cancel", {}, AbortSignal.timeout(5000))
      ).catch(() => undefined);
  }
  input.signal.throwIfAborted();
  input.signal.addEventListener("abort", close, { once: true });
  timer = setTimeout(() => {
    offerTimedOut = offered;
    close();
  }, 30000);
  try {
    const pc = await createPeer(signal, input.iceServers).catch((error: unknown) => {
      if (
        input.peerLink &&
        isRecord(error) &&
        (error.code === "MODULE_NOT_FOUND" || error.code === "ERR_DLOPEN_FAILED")
      )
        throw new ConvenePeerUnavailable();
      throw error;
    });
    pc.onStateChange((state) => {
      if (!signal.aborted && (state === "failed" || state === "closed")) {
        unavailable ||= state === "failed" && pc.iceState() === "failed";
        close();
      }
    });
    let channel: PeerChannel | undefined;
    const start = () => {
      channel = peerChannel(pc.createDataChannel("session"), signal);
    };
    const trickle =
      connection_id === undefined ? undefined : await gatherTrickle(pc, signal, start);
    const sdp = trickle?.sdp ?? (await gatherPeer(pc, signal, start));
    if (!channel) throw new Error("Missing session channel");
    offered = true;
    const response = await post(
      "offer",
      {
        runner_id: input.runnerId,
        ...(input.authorization
          ? {
              preauth: peerProof(
                input.authorization,
                session_id,
                sdp,
                Math.floor(Date.now() / 1000),
              ),
            }
          : {}),
        environment_id: input.environmentId,
        sdp,
        ...(trickle ? { trickle: true, connection_id } : {}),
      },
      signal,
    );
    if (!response.ok) {
      if (!trickle && response.status === 409) {
        const failure = await response.json().catch(() => null);
        if (
          isRecord(failure) &&
          failure.success === false &&
          isRecord(failure.error) &&
          failure.error.code === "RELAY_DIRECT_UNAVAILABLE"
        )
          throw new ConvenePeerUnavailable();
      }
      throw Object.assign(new Error("Peer authorization failed"), { httpStatus: response.status });
    }
    const data = peerResponseData(await response.json());
    if (
      data?.session_id !== session_id ||
      typeof data.sdp !== "string" ||
      typeof data.expires_at !== "string"
    )
      throw new Error("Invalid peer answer");
    if (trickle && (data.trickle !== true || data.connection_id !== connection_id))
      throw new Error("Peer negotiation mismatch");
    expiresAt = Date.parse(data.expires_at);
    if (input.authorization) {
      verifyAnswer(
        input.authorization,
        session_id,
        data.sdp,
        data.target_proof,
        Math.floor(Date.now() / 1000),
      );
      expiresAt = Math.min(expiresAt, input.authorization.permit.exp * 1000);
    }
    const ttl = expiresAt - Date.now();
    if (!(ttl > 0)) throw new Error("Peer authorization expired");
    signal.throwIfAborted();
    pc.onIceStateChange((state) => {
      if (state === "failed" && !signal.aborted) {
        unavailable = true;
        close();
      }
    });
    pc.setRemoteDescription(data.sdp, "answer");
    clearTimeout(timer);
    const cutoff = () => {
      unavailable = pc.iceState() === "checking";
      close();
    };
    timer = setTimeout(
      () => {
        // Starting ICE sooner must not take away the previous late-connect window.
        const extra = Math.min(trickle?.savedMs ?? 0, expiresAt - Date.now());
        if (confirmed && extra > 0 && pc.iceState() === "checking") {
          timer = setTimeout(cutoff, extra);
        } else cutoff();
      },
      Math.min(15000, ttl),
    );
    const identify = async (channel: PeerChannel) => {
      await channel.ready();
      if ((await channel.read()) !== session_id) throw new Error("Peer session mismatch");
      signal.throwIfAborted();
      channel.closed.throwIfAborted();
      channel.closed.addEventListener("abort", close, { once: true });
      trickle?.seal();
    };
    await Promise.all([
      identify(channel),
      trickle
        ?.upload(async (seq, candidates, end) => {
          const response = await post(
            "candidates",
            { connection_id, seq, candidates, end },
            signal,
          );
          if (response.status === 401 || response.status === 403)
            throw Object.assign(new Error("Peer candidates rejected"), {
              httpStatus: response.status,
            });
          if (!response.ok) throw new Error("Peer candidates rejected");
          const data = peerResponseData(await response.json());
          signal.throwIfAborted();
          if (
            data?.accepted !== true ||
            data.session_id !== session_id ||
            data.connection_id !== connection_id ||
            data.seq !== seq ||
            data.end !== end
          )
            throw new Error("Peer candidate confirmation mismatch");
          confirmed = end;
        })
        .catch((cause: unknown) => {
          // A lost batch response is not a transient discovery failure during recovery.
          const error = new Error("Peer candidate confirmation failed", { cause });
          if (isPeerDenial(cause)) throw Object.assign(error, { httpStatus: cause.httpStatus });
          throw error;
        }),
    ]);
    signal.throwIfAborted();
    if (expiresAt <= Date.now()) throw new Error("Peer authorization expired");
    clearTimeout(timer);
    timer = setTimeout(close, expiresAt - Date.now());
    return {
      close,
      closed: signal,
      sessionId: session_id,
      get expiresAt() {
        return expiresAt;
      },
      extend(until: number) {
        if (!input.authorization || signal.aborted || Date.now() >= expiresAt || until <= expiresAt)
          return false;
        clearTimeout(timer);
        expiresAt = until;
        timer = setTimeout(close, until - Date.now());
        return true;
      },
      selectedPair: selectedPeerTypes(pc),
      async open(kind: Kind, abort: AbortSignal) {
        signal.throwIfAborted();
        abort.throwIfAborted();
        const stream = peerChannel(pc.createDataChannel(kind), AbortSignal.any([signal, abort]));
        await stream.ready();
        return stream;
      },
    };
  } catch (error) {
    close();
    // Neither a relay grant nor a recovery offer may race the previous authorization.
    input.signal.throwIfAborted();
    const cancelled = await cancellation;
    input.signal.throwIfAborted();
    if (cancelled?.status === 401 || cancelled?.status === 403)
      throw Object.assign(new Error("Peer cancellation refused", { cause: error }), {
        httpStatus: cancelled.status,
      });
    if (offered && !cancelled?.ok) {
      if (isPeerDenial(error)) throw error;
      throw new Error("Peer cancellation unconfirmed", { cause: error });
    }
    if (offerTimedOut && error instanceof DOMException && error.name === "AbortError")
      throw new DOMException("Peer offer timed out", "TimeoutError");
    if (
      input.peerLink &&
      !offered &&
      error instanceof Error &&
      error.message === "Missing local UDP candidate"
    )
      throw new ConvenePeerUnavailable();
    if (unavailable && confirmed && expiresAt > Date.now()) throw new ConvenePeerUnavailable();
    throw error;
  }
}
