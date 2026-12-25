// oxlint-disable effecttsgo/crypto-random-uuid, effecttsgo/global-date, effecttsgo/global-fetch, effecttsgo/global-timers -- Electron main and Runner use this Promise adapter outside an Effect runtime. Native timers and fetch share the session AbortSignal.
import * as Schema from "effect/Schema";
import type { DataChannel, PeerConnection } from "node-datachannel";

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

let activePeers = 0;
export async function createPeer(signal: AbortSignal, iceServers: readonly string[] = []) {
  const { PeerConnection, cleanup } = await import("node-datachannel");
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

export async function openConvenePeer(input: {
  runnerId: string;
  environmentId: string;
  baseUrl: string;
  accessToken: string;
  signal: AbortSignal;
  iceServers?: readonly string[];
}) {
  const session_id = crypto.randomUUID();
  const session = new AbortController();
  const signal = session.signal;
  const endpoint = input.baseUrl.replace(/\/$/, "") + "/api/v1/desktop/p2p/";
  const post = (path: string, body: object, abort: AbortSignal) =>
    fetch(endpoint + path, {
      method: "POST",
      redirect: "error",
      signal: abort,
      headers: { "content-type": "application/json", authorization: "Bearer " + input.accessToken },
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
      cancellation = post("cancel", {}, AbortSignal.timeout(5000)).catch(() => undefined);
  }
  input.signal.throwIfAborted();
  input.signal.addEventListener("abort", close, { once: true });
  timer = setTimeout(() => {
    offerTimedOut = offered;
    close();
  }, 30000);
  try {
    const pc = await createPeer(signal, input.iceServers);
    pc.onStateChange((state) => {
      if (state === "failed" || state === "closed") {
        unavailable ||= state === "failed" && pc.iceState() === "failed";
        close();
      }
    });
    let channel: PeerChannel | undefined;
    const sdp = await gatherPeer(pc, signal, () => {
      channel = peerChannel(pc.createDataChannel("session"), signal);
    });
    if (!channel) throw new Error("Missing session channel");
    offered = true;
    const response = await post(
      "offer",
      { runner_id: input.runnerId, environment_id: input.environmentId, sdp },
      signal,
    );
    if (!response.ok) {
      if (response.status === 409) {
        const failure = await response.json().catch(() => null);
        if (failure?.success === false && failure.error?.code === "RELAY_DIRECT_UNAVAILABLE")
          throw new ConvenePeerUnavailable();
      }
      throw Object.assign(new Error("Peer authorization failed"), { httpStatus: response.status });
    }
    const { success, data } = await response.json();
    if (success !== true || data?.session_id !== session_id || typeof data.sdp !== "string")
      throw new Error("Invalid peer answer");
    const ttl = Date.parse(data.expires_at) - Date.now();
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
    timer = setTimeout(() => {
      unavailable = pc.iceState() === "checking";
      close();
    }, 15000);
    await channel.ready();
    if ((await channel.read()) !== session_id) throw new Error("Peer session mismatch");
    signal.throwIfAborted();
    channel.closed.throwIfAborted();
    channel.closed.addEventListener("abort", close, { once: true });
    clearTimeout(timer);
    timer = setTimeout(close, Date.parse(data.expires_at) - Date.now());
    return {
      close,
      closed: signal,
      expiresAt: Date.parse(data.expires_at),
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
    // A lost answer can leave the Runner authorized. Finish bounded cancellation
    // before the next discovery can start a replacement offer.
    input.signal.throwIfAborted();
    if (!unavailable) {
      const cancelled = await cancellation;
      input.signal.throwIfAborted();
      if (cancelled?.status === 401 || cancelled?.status === 403)
        throw new Error("Peer cancellation refused", { cause: error });
    }
    if (offerTimedOut && error instanceof DOMException && error.name === "AbortError")
      throw new DOMException("Peer offer timed out", "TimeoutError");
    if (unavailable) throw new ConvenePeerUnavailable();
    throw error;
  }
}
