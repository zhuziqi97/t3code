import { assert, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import * as ConveneSessionLeases from "./ConveneSessionLeases.ts";

const firstConnection = "00000000-0000-4000-8000-000000000001";
const nextConnection = "00000000-0000-4000-8000-000000000002";
const firstLease = "00000000-0000-4000-8000-000000000003";
const secondLease = "00000000-0000-4000-8000-000000000004";
const revokedLease = "00000000-0000-4000-8000-000000000005";
const firstSession = "00000000-0000-4000-8000-000000000006";
const secondSession = "00000000-0000-4000-8000-000000000007";
const dataUrl = "wss://relay.example/prefix/_convene/data";

const fixture = Effect.gen(function* () {
  const leases = yield* ConveneSessionLeases.make();
  const started = yield* Queue.unbounded<string>();
  const stopped = yield* Queue.unbounded<string>();
  const sent = yield* Queue.unbounded<object>();
  const wallTime = yield* Clock.currentTimeMillis;
  const owner = yield* Effect.scope;
  const connection = Effect.fnUntraced(function* (connectionId: string, longLease = false) {
    const scope = yield* Scope.fork(owner);
    const handle = yield* leases
      .connect({
        connectionId,
        longLease,
        peerEnvironmentId: "target",
        dataUrl,
        send: (frame) => Queue.offer(sent, frame).pipe(Effect.asVoid),
        open: ({ REQUEST_ID }, _, peerLink) =>
          Effect.acquireUseRelease(
            Queue.offer(started, peerLink ? "peer:" + REQUEST_ID : REQUEST_ID),
            () => Effect.never,
            () => Queue.offer(stopped, REQUEST_ID),
          ),
      })
      .pipe(Effect.provideService(Scope.Scope, scope));
    return { handle, close: Scope.close(scope, Exit.void) };
  });
  const upsert = (leaseId: string, sessionId: string, seconds: number, revision = 1) => ({
    TYPE: "LEASE_UPSERT",
    CONNECTION_ID: firstConnection,
    LEASE_ID: leaseId,
    REMOTE_SESSION_ID: sessionId,
    REVISION: revision,
    EXPIRES_AT: DateTime.formatIso(DateTime.makeUnsafe(wallTime + seconds * 1_000)),
  });
  return { leases, connection, upsert, started, stopped, sent };
});

const open = (requestId: string, leaseId: string, sessionId: string) => ({
  TYPE: "OPEN_DATA_CHANNEL",
  REQUEST_ID: requestId,
  CONNECTION_ID: firstConnection,
  LEASE_ID: leaseId,
  REMOTE_SESSION_ID: sessionId,
  KIND: "WS",
  DATA_URL: dataUrl,
  BIND_TOKEN: "one-use",
  REPORT_THRESHOLD_MS: 0,
});

it.effect("admits owner-bound data only after a lease and closes only the addressed lease", () =>
  Effect.gen(function* () {
    const { connection, upsert, started, stopped, sent } = yield* fixture;
    const { handle } = yield* connection(firstConnection);
    const first = open("first", firstLease, firstSession);
    const second = open("second", secondLease, secondSession);
    yield* handle(first);
    assert.deepInclude(yield* Queue.take(sent), { OUTCOME: "failed", REQUEST_ID: "first" });

    yield* handle(upsert(firstLease, firstSession, 20));
    yield* handle(upsert(secondLease, secondSession, 60));
    assert.deepInclude(yield* Queue.take(sent), { TYPE: "LEASE_ACK", LEASE_ID: firstLease });
    assert.deepInclude(yield* Queue.take(sent), { TYPE: "LEASE_ACK", LEASE_ID: secondLease });
    yield* handle({ ...first, REMOTE_SESSION_ID: secondSession });
    yield* handle({ ...first, DATA_URL: "wss://relay.example/other/_convene/data" });
    yield* handle({ ...first, DATA_URL: "wss://elsewhere.example/prefix/_convene/data" });
    for (let attempt = 0; attempt < 3; attempt++)
      assert.deepInclude(yield* Queue.take(sent), { OUTCOME: "failed", REQUEST_ID: "first" });
    assert.isTrue(Option.isNone(yield* Queue.poll(started)));

    yield* handle(first);
    assert.equal(yield* Queue.take(started), "first");
    yield* handle(second);
    assert.equal(yield* Queue.take(started), "second");
    yield* handle(upsert(secondLease, secondSession, 80, 2));
    assert.deepInclude(yield* Queue.take(sent), {
      TYPE: "LEASE_ACK",
      LEASE_ID: secondLease,
      REVISION: 2,
    });
    yield* handle({
      TYPE: "LEASE_REVOKE",
      CONNECTION_ID: firstConnection,
      LEASE_ID: secondLease,
      REVISION: 1,
    });
    yield* handle({
      TYPE: "CANCEL_DATA_CHANNEL",
      CONNECTION_ID: nextConnection,
      REQUEST_ID: "second",
    });
    yield* handle({
      TYPE: "CANCEL_DATA_CHANNEL",
      CONNECTION_ID: firstConnection,
      REQUEST_ID: "first",
    });
    assert.equal(yield* Queue.take(stopped), "first");
    yield* handle({ ...first, REQUEST_ID: "first-again" });
    assert.equal(yield* Queue.take(started), "first-again");
    yield* handle(upsert(firstLease, firstSession, 60));
    yield* TestClock.adjust("20 seconds");
    assert.equal(yield* Queue.take(stopped), "first-again");
    yield* handle(upsert(firstLease, firstSession, 80, 2));
    yield* handle({ ...first, REQUEST_ID: "expired" });
    assert.deepInclude(yield* Queue.take(sent), { OUTCOME: "failed", REQUEST_ID: "expired" });
    yield* handle({
      TYPE: "LEASE_REVOKE",
      CONNECTION_ID: firstConnection,
      LEASE_ID: secondLease,
      REVISION: 3,
    });
    assert.equal(yield* Queue.take(stopped), "second");
  }).pipe(Effect.scoped),
);

it.effect(
  "resynchronizes a surviving lease after a long disconnect without moving its expiry",
  () =>
    Effect.gen(function* () {
      const { leases, connection, upsert, started, stopped, sent } = yield* fixture;
      const first = yield* connection(firstConnection);
      const long = upsert(firstLease, firstSession, 950);
      const short = upsert(secondLease, secondSession, 30);
      const revoked = upsert(revokedLease, secondSession, 70);
      for (const grant of [long, short, revoked]) {
        yield* first.handle(grant);
        yield* Queue.take(sent);
      }
      yield* first.handle(open("old-stream", firstLease, firstSession));
      assert.equal(yield* Queue.take(started), "old-stream");
      yield* first.handle({
        TYPE: "LEASE_REVOKE",
        CONNECTION_ID: firstConnection,
        LEASE_ID: revokedLease,
        REVISION: 2,
      });
      yield* first.close;
      assert.equal(yield* Queue.take(stopped), "old-stream");
      yield* TestClock.adjust("36 seconds");
      assert.isTrue(yield* leases.hasLiveLease);

      const next = yield* connection(nextConnection);
      const current = (frame: object) => next.handle({ ...frame, CONNECTION_ID: nextConnection });
      const resumed = open("new-stream", firstLease, firstSession);
      yield* current(resumed);
      assert.deepInclude(yield* Queue.take(sent), { OUTCOME: "failed", REQUEST_ID: "new-stream" });
      yield* current({ ...long, REMOTE_SESSION_ID: secondSession });
      yield* current({ ...long, EXPIRES_AT: short.EXPIRES_AT });
      yield* current(short);
      yield* current({ ...revoked, REVISION: 3 });
      assert.isTrue(Option.isNone(yield* Queue.poll(sent)));

      yield* current(long);
      assert.deepInclude(yield* Queue.take(sent), {
        TYPE: "LEASE_ACK",
        CONNECTION_ID: nextConnection,
        LEASE_ID: firstLease,
        REVISION: 1,
      });
      yield* current(resumed);
      assert.equal(yield* Queue.take(started), "new-stream");
      yield* TestClock.adjust("864 seconds");
      assert.equal(yield* Queue.take(stopped), "new-stream");
      assert.isFalse(yield* leases.hasLiveLease);
    }).pipe(Effect.scoped),
);

it.effect(
  "keeps a negotiated long lease across the old cap without extending its deadline on resume",
  () =>
    Effect.gen(function* () {
      const { connection, upsert, started, stopped, sent, leases } = yield* fixture;
      const first = yield* connection(firstConnection, true);
      const grant = upsert(firstLease, firstSession, 950);
      const short = upsert(secondLease, secondSession, 35);
      yield* first.handle(grant);
      yield* first.handle(short);
      assert.deepInclude(yield* Queue.take(sent), { TYPE: "LEASE_ACK", REVISION: 1 });
      assert.deepInclude(yield* Queue.take(sent), { TYPE: "LEASE_ACK", LEASE_ID: secondLease });
      yield* first.handle(open("short", secondLease, secondSession));
      assert.equal(yield* Queue.take(started), "short");
      yield* TestClock.adjust("35 seconds");
      assert.equal(yield* Queue.take(stopped), "short");
      yield* TestClock.adjust("875 seconds");
      assert.isTrue(yield* leases.hasLiveLease);

      yield* first.close;
      const next = yield* connection(nextConnection, true);
      yield* next.handle({ ...grant, CONNECTION_ID: nextConnection });
      assert.deepInclude(yield* Queue.take(sent), { TYPE: "LEASE_ACK", REVISION: 1 });
      yield* next.handle({
        ...open("resumed", firstLease, firstSession),
        CONNECTION_ID: nextConnection,
      });
      assert.equal(yield* Queue.take(started), "resumed");
      yield* TestClock.adjust("40 seconds");
      assert.equal(yield* Queue.take(stopped), "resumed");
      assert.isFalse(yield* leases.hasLiveLease);
    }).pipe(Effect.scoped),
);

it.effect("isolates peer leases by target and never upgrades them to owner Web access", () =>
  Effect.gen(function* () {
    const { connection, upsert, started, sent } = yield* fixture;
    const { handle } = yield* connection(firstConnection);
    const grant = {
      ...upsert(firstLease, firstSession, 60),
      ACCESS: "PEER_LINK",
      SOURCE_RUNNER_ID: nextConnection,
      ENVIRONMENT_ID: "target",
    };
    yield* handle({ ...grant, ENVIRONMENT_ID: "other" });
    assert.isTrue(Option.isNone(yield* Queue.poll(sent)));
    yield* handle(grant);
    assert.deepInclude(yield* Queue.take(sent), { TYPE: "LEASE_ACK" });
    yield* handle(upsert(firstLease, firstSession, 60, 2));
    const request = open("request", firstLease, firstSession);
    yield* handle(request);
    assert.deepInclude(yield* Queue.take(sent), { OUTCOME: "failed" });
    yield* handle({ ...request, KIND: "HTTP" });
    assert.equal(yield* Queue.take(started), "peer:request");
  }).pipe(Effect.scoped),
);
