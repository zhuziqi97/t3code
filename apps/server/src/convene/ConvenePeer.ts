import type { Preauth, Accepted } from "./ConvenePreauth.ts";
import { ConvenePeerControl, type ConvenePeerResult } from "@t3tools/contracts/convene";
import {
  createPeer,
  gatherPeer,
  peerChannel,
  selectedPeerTypes,
  type PeerChannel,
} from "@t3tools/shared/convenePeer";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import * as ConveneDataChannel from "./ConveneDataChannel.ts";

type Offer = Extract<typeof ConvenePeerControl.Type, { TYPE: "P2P_OFFER" }>;
type Batch = Extract<typeof ConvenePeerControl.Type, { TYPE: "P2P_CANDIDATES" }>;
type Session = { accept?: (batch: Batch) => boolean };
type Send = (result: typeof ConvenePeerResult.Type) => Effect.Effect<void, Socket.SocketError>;
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(ConvenePeerControl));

const stopped = (signal: AbortSignal) =>
  Effect.callback<void>((resume) => {
    const done = () => resume(Effect.void);
    if (signal.aborted) return done();
    signal.addEventListener("abort", done, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", done));
  });

function makeSocket(channel: PeerChannel) {
  const write = (frame: string | Uint8Array | Socket.CloseEvent) =>
    Socket.isCloseEvent(frame)
      ? Effect.sync(channel.close)
      : Effect.tryPromise({
          try: () => channel.write(frame),
          catch: (cause) =>
            new Socket.SocketError({ reason: new Socket.SocketWriteError({ cause }) }),
        });
  return Socket.make({
    reader: Effect.succeed({
      pull: Effect.tryPromise({
        try: async () => [await channel.read()] as const,
        catch: () =>
          new Socket.SocketError({ reason: new Socket.SocketCloseError({ code: 1006 }) }),
      }),
      upgrade: Socket.SocketUpgradeError.unsupported,
    }),
    writer: Effect.succeed({
      write,
      writeAll: (frames) => Effect.forEach(frames, write, { discard: true }),
    }),
  });
}

const peerError = (cause: unknown) =>
  new Socket.SocketError({ reason: new Socket.SocketWriteError({ cause }) });
const serve = Effect.fn("ConvenePeer.serve")(function* (
  offer: Offer,
  send: Send,
  sessionState: Session,
  accepted?: Accepted,
) {
  const owner = yield* Effect.acquireRelease(
    Effect.sync(() => new AbortController()),
    (c) => Effect.sync(() => c.abort()),
  );
  const incoming = yield* Queue.unbounded<{ label: string; channel: PeerChannel }>();
  const { pc, sdp } = yield* Effect.tryPromise({
    catch: peerError,
    try: async () => {
      const pc = await createPeer(owner.signal, offer.ICE_SERVERS);
      pc.onStateChange((state) => {
        if (state === "closed" || state === "failed") owner.abort();
      });
      pc.onDataChannel((dc) => {
        if (owner.signal.aborted) return;
        const channel = peerChannel(dc, owner.signal);
        Queue.offerUnsafe(incoming, { label: dc.getLabel(), channel });
      });
      const sdp = await gatherPeer(pc, owner.signal, () =>
        pc.setRemoteDescription(offer.SDP, "offer"),
      );
      return { pc, sdp };
    },
  }).pipe(Effect.timeout("12 seconds"));
  let ready = !offer.TRICKLE;
  if (offer.TRICKLE) {
    let next = 1;
    sessionState.accept = (batch) => {
      if (
        owner.signal.aborted ||
        ready ||
        batch.CONNECTION_ID !== offer.CONNECTION_ID ||
        batch.SEQ !== next ||
        (!batch.END && !batch.CANDIDATES.length)
      )
        return false;
      try {
        for (const { CANDIDATE, MID } of batch.CANDIDATES) pc.addRemoteCandidate(CANDIDATE, MID);
      } catch {
        return false;
      }
      next++;
      ready = batch.END;
      return true;
    };
  }
  yield* send({
    TYPE: "P2P_ANSWER",
    SESSION_ID: offer.SESSION_ID,
    SDP: sdp,
    ...(accepted ? { TARGET_PROOF: accepted.sign(sdp) } : {}),
    ...(offer.TRICKLE && offer.CONNECTION_ID
      ? { TRICKLE: true, CONNECTION_ID: offer.CONNECTION_ID }
      : {}),
  });
  const receive = Effect.gen(function* () {
    const session = yield* Queue.take(incoming).pipe(Effect.timeout("30 seconds"));
    if (session.label !== "session") return;
    session.channel.closed.addEventListener("abort", () => owner.abort(), { once: true });
    yield* Effect.tryPromise({
      catch: peerError,
      try: async () => {
        await session.channel.ready();
        await session.channel.write(offer.SESSION_ID);
      },
    });
    yield* Effect.logInfo("Convene peer connected", selectedPeerTypes(pc));
    while (true) {
      const { label, channel } = yield* Queue.take(incoming);
      if (!ready || (offer.ACCESS && label !== "HTTP") || (label !== "HTTP" && label !== "WS")) {
        channel.close();
        continue;
      }
      yield* ConveneDataChannel.open(
        "",
        {
          TYPE: "OPEN_DATA_CHANNEL",
          KIND: label,
          CONNECTION_ID: offer.SESSION_ID,
          REQUEST_ID: offer.SESSION_ID,
        },
        undefined,
        {
          receivedAt: yield* Clock.currentTimeNanos,
          noHeartbeat: true,
          peerLink: offer.ACCESS === "PEER_LINK",
          peer: makeSocket(channel),
        },
      ).pipe(
        Effect.raceFirst(stopped(channel.closed)),
        Effect.ensuring(Effect.sync(channel.close)),
        Effect.forkScoped,
      );
    }
  });
  yield* Effect.raceFirst(receive, stopped(owner.signal));
});

export function make(runnerId: string, environmentId: string, send: Send, preauth?: Preauth) {
  const sessions = new Map<
    string,
    { fiber: Fiber.Fiber<void, unknown>; state: Session; expiresAt: number }
  >();
  return Effect.fn("ConvenePeer.control")(function* (text: string, connectionId: string) {
    const decoded = decode(text);
    if (Option.isNone(decoded)) return;
    const control = decoded.value;
    const id = control.SESSION_ID;
    const active = sessions.get(id);
    if (control.TYPE === "P2P_CANCEL") {
      if (active) yield* Fiber.interrupt(active.fiber);
      return;
    }
    const now = yield* Clock.currentTimeMillis;
    if (control.TYPE === "P2P_CANDIDATES") {
      const accepted =
        control.CONNECTION_ID === connectionId &&
        active !== undefined &&
        active.expiresAt > now &&
        active.state.accept?.(control) === true;
      if (!accepted && active) yield* Fiber.interrupt(active.fiber);
      return yield* send({
        TYPE: "P2P_CANDIDATES_ACK",
        SESSION_ID: id,
        CONNECTION_ID: control.CONNECTION_ID,
        SEQ: control.SEQ,
        END: control.END,
        ACCEPTED: accepted,
      });
    }
    const reject = send({ TYPE: "P2P_REJECT", SESSION_ID: id });
    const authorization =
      control.PREAUTH && !control.ACCESS
        ? preauth?.accept(control.PREAUTH, id, Math.floor(now / 1000), { sdp: control.SDP })
        : undefined;
    if (control.PREAUTH && !authorization) return yield* reject;
    const expiresAt = Math.min(Date.parse(control.EXPIRES_AT), authorization?.expiry ?? Infinity);
    const ttl = expiresAt - now;
    if (
      active ||
      control.CONNECTION_ID !== (control.TRICKLE ? connectionId : undefined) ||
      control.RUNNER_ID !== runnerId ||
      (control.ACCESS !== undefined) !== (control.SOURCE_RUNNER_ID !== undefined) ||
      control.SOURCE_RUNNER_ID === runnerId ||
      control.ENVIRONMENT_ID !== environmentId ||
      !(ttl > 0)
    )
      return yield* reject;
    const state: Session = {};
    let answered = false;
    const fiber = yield* serve(
      control,
      (result) =>
        send(result).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              answered = true;
            }),
          ),
        ),
      state,
      authorization,
    ).pipe(
      Effect.raceFirst(authorization ? stopped(authorization.signal) : Effect.never),
      Effect.scoped,
      Effect.timeout(ttl),
      Effect.catch(() => (answered ? Effect.void : reject)),
      Effect.ensuring(Effect.sync(() => sessions.delete(id))),
      Effect.forkScoped,
    );
    sessions.set(id, { fiber, state, expiresAt });
  });
}
