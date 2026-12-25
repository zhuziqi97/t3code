import { ConvenePeerControl, type ConvenePeerResult } from "@t3tools/contracts";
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
const serve = Effect.fn("ConvenePeer.serve")(function* (offer: Offer, send: Send) {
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
  yield* send({ TYPE: "P2P_ANSWER", SESSION_ID: offer.SESSION_ID, SDP: sdp });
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
      if (label !== "HTTP" && label !== "WS") {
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
        { receivedAt: yield* Clock.currentTimeNanos, noHeartbeat: true, peer: makeSocket(channel) },
      ).pipe(
        Effect.raceFirst(stopped(channel.closed)),
        Effect.ensuring(Effect.sync(channel.close)),
        Effect.forkScoped,
      );
    }
  });
  yield* Effect.raceFirst(receive, stopped(owner.signal));
});

export function make(runnerId: string, environmentId: string, send: Send) {
  const sessions = new Map<string, Fiber.Fiber<void, unknown>>();
  return Effect.fn("ConvenePeer.control")(function* (text: string) {
    const decoded = decode(text);
    if (Option.isNone(decoded)) return;
    const control = decoded.value;
    const id = control.SESSION_ID;
    const active = sessions.get(id);
    if (control.TYPE === "P2P_CANCEL") {
      if (active) yield* Fiber.interrupt(active);
      return;
    }
    const reject = send({ TYPE: "P2P_REJECT", SESSION_ID: id });
    const ttl = Date.parse(control.EXPIRES_AT) - (yield* Clock.currentTimeMillis);
    if (
      active ||
      control.RUNNER_ID !== runnerId ||
      control.ENVIRONMENT_ID !== environmentId ||
      !(ttl > 0)
    )
      return yield* reject;
    let answered = false;
    const fiber = yield* serve(control, (result) =>
      send(result).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            answered = true;
          }),
        ),
      ),
    ).pipe(
      Effect.scoped,
      Effect.timeout(ttl),
      Effect.catch(() => (answered ? Effect.void : reject)),
      Effect.ensuring(Effect.sync(() => sessions.delete(id))),
      Effect.forkScoped,
    );
    sessions.set(id, fiber);
  });
}
