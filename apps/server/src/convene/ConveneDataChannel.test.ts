import * as NodeWS from "@effect/platform-node/NodeWS";
import { assert, it } from "@effect/vitest";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Exit from "effect/Exit";

import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import type { ConveneDataResult } from "@t3tools/contracts/convene";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as ConveneDataChannel from "./ConveneDataChannel.ts";
import * as ConveneNative from "./ConveneNative.ts";
import * as ConvenePlatform from "./ConvenePlatform.ts";
import * as ConveneWeb from "./ConveneWeb.ts";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeJsonRecord = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

it.effect("reports token failure to the requesting control owner without exposing its cause", () =>
  Effect.gen(function* () {
    const results: Array<unknown> = [];
    const exit = yield* ConveneDataChannel.open(
      "http://unused",
      {
        TYPE: "OPEN_DATA_CHANNEL",
        REQUEST_ID: "failed-request",
        CONNECTION_ID: "owner",
        KIND: "HTTP",
        REPORT_THRESHOLD_MS: 1000,
      },
      (result) =>
        Effect.sync(() => {
          results.push(result);
        }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(ConvenePlatform.ConvenePlatform)({
            changes: yield* PubSub.unbounded<ConvenePlatform.ConnectionChange>(),
            accessToken: Effect.fail(
              new ConvenePlatform.ConvenePlatformError({
                operation: "refresh",
                cause: new Error("private credential"),
              }),
            ),
          }),
          Layer.mock(ConveneNative.ConveneNative)({}),
          Layer.mock(ConveneWeb.ConveneWeb)({}),
        ),
      ),
      Effect.scoped,
      Effect.exit,
    );
    assert.isTrue(Exit.isFailure(exit));
    assert.equal(results.length, 1);
    assert.include(results[0], {
      TYPE: "DATA_CHANNEL_RESULT",
      REQUEST_ID: "failed-request",
      CONNECTION_ID: "owner",
      OUTCOME: "failed",
      STAGE: "token",
      ERROR_CODE: "ConvenePlatformError",
    });
    assert.notInclude(JSON.stringify(results), "private credential");
  }),
);

it.live.each(["platform", "cloud"] as const)("relays WebSocket frames through %s", (transport) =>
  Effect.gen(function* () {
    const completed = yield* Deferred.make<void>();
    const results: Array<typeof ConveneDataResult.Type> = [];
    const bytes = new Uint8Array(3 * 1024 * 1024).fill(197);
    const routes = Layer.mergeAll(
      HttpRouter.add(
        "GET",
        "/native-ws",
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const socket = yield* request.upgrade;
          const writer = yield* socket.writer;
          const reader = yield* socket.reader;
          let count = 0;
          while (count < 3)
            for (const frame of yield* reader.pull) {
              yield* writer.write(frame);
              count++;
            }
          yield* writer.write(new Socket.CloseEvent(1011, "native close reason"));
          return HttpServerResponse.empty();
        }),
      ),
      HttpRouter.add(
        "GET",
        transport === "cloud" ? "/data" : "/api/v1/execution-runners/data",
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const socket = yield* request.upgrade;
          const reader = yield* socket.reader;
          const writer = yield* socket.writer;
          const send = (value: object) =>
            encodeJson(value).pipe(Effect.flatMap((text) => writer.writeAll([text])));
          let accepted = false;
          while (!accepted)
            for (const frame of yield* reader.pull) {
              const message = yield* decodeJsonRecord(frame);
              if (message.TYPE === "AUTHENTICATE")
                assert.equal(
                  message.TOKEN,
                  transport === "cloud" ? "one-use-token" : "device-access",
                );
              if (message.TYPE === "BIND_DATA_CHANNEL")
                yield* send({
                  TYPE: "WS_OPEN",
                  PATH: "/native-ws",
                  PROTOCOL: null,
                  ACCESS: "WEB",
                });
              if (message.TYPE === "WS_ACCEPT") accepted = true;
            }
          yield* writer.writeAll(['{"TYPE":"ERROR","MESSAGE":"application text"}', bytes, ""]);
          const frames: Array<string | Uint8Array> = [];
          while (frames.length < 3) frames.push(...(yield* reader.pull));
          assert.deepEqual(frames, ['{"TYPE":"ERROR","MESSAGE":"application text"}', bytes, ""]);
          const closed = yield* Effect.flip(reader.pull);
          assert.equal(closed.reason._tag, "SocketCloseError");
          if (closed.reason._tag === "SocketCloseError") {
            assert.equal(closed.reason.code, 1011);
            assert.equal(closed.reason.closeReason, "native close reason");
          }
          yield* Deferred.succeed(completed, undefined);
          return HttpServerResponse.empty();
        }),
      ),
    );
    const services = yield* Layer.build(
      HttpRouter.serve(routes, { disableListenLog: true }).pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
      ),
    );
    const server = Context.get(services, HttpServer.HttpServer);
    const base = HttpServer.formatAddress(server.address);
    const dependencies = Layer.mergeAll(
      Layer.mock(ConvenePlatform.ConvenePlatform)({
        changes: yield* PubSub.unbounded<ConvenePlatform.ConnectionChange>(),
        readConnection: Effect.succeedNone,
        accessToken:
          transport === "cloud"
            ? Effect.die("Cloud must not read the device access token")
            : Effect.succeed("device-access"),
        beginPairing: () => Effect.die("unused"),
        finishPairing: () => Effect.die("unused"),
        disconnect: Effect.void,
        credential: () => Effect.die("unused"),
      }),
      Layer.succeed(ConveneNative.ConveneNative, {
        handle: () => Effect.die("Web cannot reach module RPC"),
      }),
      Layer.succeed(ConveneWeb.ConveneWeb, {
        extendUntil: () => Effect.die("Unexpected renewal"),
        http: () => Effect.die("unused"),
        websocket: (path) =>
          Socket.makeWebSocket(base.replace("http:", "ws:") + path).pipe(
            Effect.provide(NodeWS.layerWebSocketConstructor),
          ),
      }),
    );
    const running = yield* ConveneDataChannel.open(
      base,
      {
        TYPE: "OPEN_DATA_CHANNEL",
        REQUEST_ID: "owned",
        CONNECTION_ID: "owned",
        KIND: "WS",
        REPORT_THRESHOLD_MS: 1_000_000,
        ...(transport === "cloud"
          ? { DATA_URL: base.replace("http:", "ws:") + "/data", BIND_TOKEN: "one-use-token" }
          : {}),
      },
      (result) =>
        Effect.sync(() => {
          results.push(result);
        }),
    ).pipe(Effect.provide(dependencies), Effect.forkScoped);
    yield* Effect.raceFirst(Deferred.await(completed), Fiber.join(running));
    yield* Fiber.join(running);
    assert.equal(results.length, 1);
    assert.include(results[0], { OUTCOME: "failed", ERROR_CODE: "SocketCloseError:1011" });
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.live.each(["platform", "cloud"] as const)("finishes HTTP resources through %s", (transport) =>
  Effect.gen(function* () {
    const results: Array<typeof ConveneDataResult.Type> = [];
    const releaseCompleted = yield* Deferred.make<void>();
    const scenarios = Array.from({ length: 40 }, (_, index) => ({
      index,
      status: index === 1 ? 204 : index === 2 ? 304 : 200,
      method: index === 0 ? ("HEAD" as const) : ("GET" as const),
      bytes: new Uint8Array(index === 38 ? 256 * 1024 : index % 2 === 0 ? 4585 : 627).fill(index),
      completed: Deferred.makeUnsafe<Uint8Array>(),
    }));
    const route = HttpRouter.add(
      "GET",
      transport === "cloud" ? "/data" : "/api/v1/execution-runners/data",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const socket = yield* request.upgrade;
        const { pull } = yield* socket.reader;
        const writer = yield* socket.writer;
        const send = (value: object) =>
          encodeJson(value).pipe(Effect.flatMap((text) => writer.writeAll([text])));
        let scenario = scenarios[0]!;
        const bytes: Array<Uint8Array> = [];
        while (true)
          for (const frame of yield* pull) {
            if (frame instanceof Uint8Array) {
              assert.isAtMost(frame.length, 48 * 1024);
              bytes.push(frame);
              continue;
            }
            const message = yield* decodeJsonRecord(frame);
            if (message.TYPE === "AUTHENTICATE")
              assert.equal(
                message.TOKEN,
                transport === "cloud" ? "one-use-token" : "device-access",
              );
            if (message.TYPE === "BIND_DATA_CHANNEL") {
              assert.property(message.TIMINGS_MS, "socket_open");
              scenario = scenarios[Number(message.REQUEST_ID)]!;
              yield* send({
                TYPE: "HTTP_OPEN",
                METHOD: scenario.method,
                PATH: `/asset/${scenario.index}`,
                HEADERS: [],
                ACCESS: "WEB",
              });
            } else if (message.TYPE === "HTTP_RESPONSE") {
              assert.equal(message.STATUS, scenario.status);
              assert.property(message.TIMINGS_MS, "response_headers");
            } else if (message.TYPE === "HTTP_DONE") {
              assert.property(message.TIMINGS_MS, "body_done");
              // GET may respond before the platform's upload direction ends.
              yield* send({ TYPE: "HTTP_END" });
              yield* Deferred.succeed(scenario.completed, new Uint8Array(Buffer.concat(bytes)));
              if (scenario.index === 0) yield* Deferred.await(releaseCompleted);
              return HttpServerResponse.empty();
            }
          }
      }),
    );
    const services = yield* Layer.build(
      HttpRouter.serve(route, { disableListenLog: true }).pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
      ),
    );
    const server = Context.get(services, HttpServer.HttpServer);
    const dependencies = Layer.mergeAll(
      Layer.mock(ConvenePlatform.ConvenePlatform)({
        changes: yield* PubSub.unbounded<ConvenePlatform.ConnectionChange>(),
        readConnection: Effect.succeedNone,
        accessToken:
          transport === "cloud"
            ? Effect.die("Cloud must not read the device access token")
            : Effect.succeed("device-access"),
        beginPairing: () => Effect.die("unused"),
        finishPairing: () => Effect.die("unused"),
        disconnect: Effect.void,
        credential: () => Effect.die("unused"),
      }),
      Layer.succeed(ConveneNative.ConveneNative, {
        handle: () => Effect.die("Web cannot reach module RPC"),
      }),
      Layer.succeed(ConveneWeb.ConveneWeb, {
        extendUntil: () => Effect.die("Unexpected renewal"),
        http: (input) =>
          Effect.sync(() => {
            const scenario = scenarios[Number(input.path.split("/").at(-1))]!;
            return HttpClientResponse.fromWeb(
              HttpClientRequest.get("http://native"),
              new Response(
                scenario.method === "HEAD" || scenario.status === 204 || scenario.status === 304
                  ? null
                  : scenario.bytes,
                { status: scenario.status },
              ),
            );
          }),
        websocket: () => Effect.die("unused"),
      }),
    );
    yield* Effect.forEach(
      scenarios,
      (scenario) =>
        Effect.scoped(
          Effect.gen(function* () {
            const running = yield* ConveneDataChannel.open(
              HttpServer.formatAddress(server.address),
              {
                TYPE: "OPEN_DATA_CHANNEL",
                REQUEST_ID: String(scenario.index),
                CONNECTION_ID: "owned",
                KIND: "HTTP",
                REPORT_THRESHOLD_MS: scenario.index === 39 ? 1_000_000 : 0,
                ...(transport === "cloud"
                  ? {
                      DATA_URL:
                        HttpServer.formatAddress(server.address).replace("http:", "ws:") + "/data",
                      BIND_TOKEN: "one-use-token",
                    }
                  : {}),
              },
              (result) =>
                Effect.sync(() => {
                  results.push(result);
                }),
            ).pipe(Effect.provide(dependencies), Effect.forkScoped);
            const actual = yield* Effect.raceFirst(
              Deferred.await(scenario.completed),
              Fiber.join(running).pipe(Effect.andThen(Deferred.await(scenario.completed))),
            );
            assert.deepEqual(
              actual,
              scenario.method === "HEAD" || scenario.status === 204 || scenario.status === 304
                ? new Uint8Array()
                : scenario.bytes,
            );
            if (scenario.index === 0) {
              yield* Fiber.interrupt(running);
              yield* Deferred.succeed(releaseCompleted, undefined);
            } else yield* Fiber.join(running);
          }),
        ),
      { concurrency: "unbounded", discard: true },
    );
    assert.equal(results.length, scenarios.length - 1);
    for (const result of results) {
      assert.equal(result.OUTCOME, "complete");
      assert.equal(result.STAGE, "done");
      if (result.REQUEST_ID !== "0") assert.property(result.TIMINGS_MS, "socket_closed");
      assert.containsAllKeys(result.TIMINGS_MS, [
        "token_ready",
        "socket_open",
        "bind_sent",
        "request_received",
        "response_headers",
        "body_done",
      ]);
    }
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

it.live.each(["HTTP", "WS", 4001, 4002] as const)(
  "rejects cloud %s before invoking native services",
  (scenario) =>
    Effect.gen(function* () {
      const results: Array<typeof ConveneDataResult.Type> = [];
      const services = yield* Layer.build(
        HttpRouter.serve(
          HttpRouter.add(
            "GET",
            "/data",
            Effect.gen(function* () {
              const socket = yield* (yield* HttpServerRequest.HttpServerRequest).upgrade;
              const { pull } = yield* socket.reader;
              const writer = yield* socket.writer;
              let bound = false;
              while (!bound)
                for (const frame of yield* pull)
                  if ((yield* decodeJsonRecord(frame)).TYPE === "BIND_DATA_CHANNEL") bound = true;
              if (typeof scenario === "number")
                yield* writer.write(new Socket.CloseEvent(scenario));
              else
                yield* writer.write(
                  JSON.stringify(
                    scenario === "WS"
                      ? { TYPE: "WS_OPEN", PATH: "/ws", PROTOCOL: null, ACCESS: "NATIVE" }
                      : {
                          TYPE: "HTTP_OPEN",
                          METHOD: "POST",
                          PATH: "/api/convene/native",
                          HEADERS: [],
                          ACCESS: "NATIVE",
                        },
                  ),
                );
              yield* Effect.exit(pull);
              return HttpServerResponse.empty();
            }),
          ),
          { disableListenLog: true },
        ).pipe(Layer.provideMerge(NodeHttpServer.layerTest)),
      );
      const base = HttpServer.formatAddress(Context.get(services, HttpServer.HttpServer).address);
      const exit = yield* ConveneDataChannel.open(
        base,
        {
          TYPE: "OPEN_DATA_CHANNEL",
          REQUEST_ID: "rejected",
          CONNECTION_ID: "owned",
          KIND: scenario === "WS" ? "WS" : "HTTP",
          REPORT_THRESHOLD_MS: 0,
          DATA_URL: base.replace("http:", "ws:") + "/data",
          BIND_TOKEN: "one-use-token",
        },
        (result) =>
          Effect.sync(() => {
            results.push(result);
          }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mock(ConvenePlatform.ConvenePlatform)({
              changes: yield* PubSub.unbounded<ConvenePlatform.ConnectionChange>(),
              accessToken: Effect.die("Cloud must not read the device access token"),
            }),
            Layer.succeed(ConveneNative.ConveneNative, {
              handle: () => Effect.die("Cloud cannot invoke NATIVE"),
            }),
            Layer.succeed(ConveneWeb.ConveneWeb, {
              extendUntil: () => Effect.die("Unexpected renewal"),
              http: () => Effect.die("Invalid cloud input cannot invoke Web"),
              websocket: () => Effect.die("Invalid cloud input cannot invoke Web"),
            }),
          ),
        ),
        Effect.scoped,
        Effect.exit,
      );
      assert.isTrue(Exit.isFailure(exit));
      assert.equal(results.length, 1);
      assert.include(results[0], { OUTCOME: "failed", STAGE: "request" });
      if (typeof scenario === "number")
        assert.equal(results[0]?.ERROR_CODE, `SocketCloseError:${scenario}`);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.live(
  "carries native JSON on the bound data socket and returns invalid commands without invoking native state",
  () =>
    Effect.gen(function* () {
      for (const scenario of ["valid", "invalid", "web"] as const) {
        const valid = scenario === "valid";
        const completed = yield* Deferred.make<{ status: number; result: unknown }>();
        let invoked = 0;
        const route = HttpRouter.add(
          "GET",
          "/api/v1/execution-runners/data",
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            const socket = yield* request.upgrade;
            const { pull } = yield* socket.reader;
            const writer = yield* socket.writer;
            const send = (message: object) =>
              encodeJson(message).pipe(Effect.flatMap((text) => writer.writeAll([text])));
            let received = 0;
            let status = 0;
            const body: Array<Uint8Array> = [];
            while (true)
              for (const frame of yield* pull) {
                if (frame instanceof Uint8Array) {
                  body.push(frame);
                  continue;
                }
                if (typeof frame !== "string") continue;
                const message = yield* decodeJsonRecord(frame);
                if (received++ === 0) {
                  assert.deepEqual(message, { TYPE: "AUTHENTICATE", TOKEN: "device-access" });
                } else if (message.TYPE === "BIND_DATA_CHANNEL") {
                  assert.deepEqual(message, {
                    TYPE: "BIND_DATA_CHANNEL",
                    REQUEST_ID: "owned-request",
                    CONNECTION_ID: "owned-connection",
                  });
                  yield* send({
                    TYPE: "HTTP_OPEN",
                    METHOD: scenario === "web" ? "GET" : "POST",
                    PATH: scenario === "web" ? "/api/auth/session" : "/api/convene/native",
                    ACCESS: "NATIVE",
                    HEADERS: [["content-type", "application/json"]],
                  });
                  yield* writer.writeAll([
                    new TextEncoder().encode(
                      valid
                        ? '{"operation":"OPTIONS","projectId":"native:project","workspaceKey":"root"}'
                        : '{"operation":"UNKNOWN"}',
                    ),
                  ]);
                  yield* send({ TYPE: "HTTP_END" });
                } else if (message.TYPE === "HTTP_RESPONSE") {
                  status = Number(message.STATUS);
                } else if (message.TYPE === "HTTP_DONE") {
                  const result = yield* decodeJson(new TextDecoder().decode(Buffer.concat(body)));
                  yield* Deferred.succeed(completed, { status, result });
                  return HttpServerResponse.empty();
                }
              }
          }),
        );
        const services = yield* Layer.build(
          HttpRouter.serve(route, { disableListenLog: true }).pipe(
            Layer.provideMerge(NodeHttpServer.layerTest),
          ),
        );
        const server = Context.get(services, HttpServer.HttpServer);
        const dependencies = Layer.mergeAll(
          NodeServices.layer,
          Layer.succeed(ConveneWeb.ConveneWeb, {
            extendUntil: () => Effect.die("Unexpected renewal"),
            http: () => Effect.die("Module RPC must not reach native Web."),
            websocket: () => Effect.die("Module RPC must not reach native Web."),
          }),
          Layer.mock(ConvenePlatform.ConvenePlatform)({
            changes: yield* PubSub.unbounded<ConvenePlatform.ConnectionChange>(),
            readConnection: Effect.succeedNone,
            accessToken: Effect.succeed("device-access"),
            beginPairing: () => Effect.die("unused"),
            finishPairing: () => Effect.die("unused"),
            disconnect: Effect.void,
            credential: () => Effect.die("unused"),
          }),
          Layer.succeed(ConveneNative.ConveneNative, {
            handle: (command) =>
              Effect.sync(() => {
                invoked++;
                assert.equal(command.projectId, "native:project");
                assert.equal(command.workspaceKey, "root");
                return { type: "options" as const, defaultModelSelection: null, providers: [] };
              }),
          }),
        );
        const running = yield* ConveneDataChannel.open(HttpServer.formatAddress(server.address), {
          TYPE: "OPEN_DATA_CHANNEL",
          REQUEST_ID: "owned-request",
          CONNECTION_ID: "owned-connection",
          KIND: "HTTP",
        }).pipe(Effect.provide(dependencies), Effect.forkScoped);
        const response = yield* Deferred.await(completed);
        assert.equal(response.status, valid ? 200 : scenario === "web" ? 404 : 400);
        assert.equal(invoked, valid ? 1 : 0);
        if (valid)
          assert.deepEqual(response.result, {
            type: "options",
            defaultModelSelection: null,
            providers: [],
          });
        yield* Fiber.join(running);
      }
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
