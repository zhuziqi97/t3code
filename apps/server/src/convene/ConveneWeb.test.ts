import * as TestClock from "effect/testing/TestClock";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as Socket from "effect/socket/Socket";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as ServerConfig from "../config.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ConveneWeb from "./ConveneWeb.ts";

it.live(
  "forwards HTTP bytes and WebSocket frames through native authentication and releases its session",
  () =>
    Effect.gen(function* () {
      const configContext = yield* Layer.build(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-convene-web-test-" }),
      );
      const authLayer = EnvironmentAuth.layer.pipe(
        Layer.provideMerge(SqlitePersistence.layerMemory),
        Layer.provide(ServerSecretStore.layer),
        Layer.provide(ManagedPolicy.layerTest()),
        Layer.provide(ServerEnvironment.layerIdentity),
        Layer.provide(Layer.succeedContext(configContext)),
      );
      const upgrades: Array<string | undefined> = [];
      const routes = Layer.mergeAll(
        HttpRouter.add(
          "POST",
          "/mcp",
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            assert.equal(request.headers.authorization, "Bearer peer-only");
            assert.equal(request.headers.cookie, undefined);
            assert.equal(request.headers["x-c3-peer-authorization"], undefined);
            assert.equal(request.headers["t3-mode-limit"], "auto/default");
            return HttpServerResponse.empty();
          }),
        ),
        HttpRouter.add(
          "POST",
          "/api/upload",
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            const auth = yield* EnvironmentAuth.EnvironmentAuth;
            const principal = yield* auth.authenticateHttpRequest(request);
            assert.equal(principal.subject, "convene-web");
            assert.equal(request.headers.cookie, undefined);
            assert.equal(request.headers[ConveneWeb.CONVENE_NO_HEARTBEAT_HEADER], undefined);
            assert.equal(request.headers["content-type"], "application/octet-stream");
            assert.equal(
              new URL(request.url, "http://native").searchParams.get("name"),
              "native file",
            );
            return HttpServerResponse.uint8Array(new Uint8Array(yield* request.arrayBuffer), {
              status: 201,
            });
          }),
        ),
        HttpRouter.add(
          "GET",
          "/ws",
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            const auth = yield* EnvironmentAuth.EnvironmentAuth;
            yield* auth.authenticateWebSocketUpgrade(request, "rpc");
            upgrades.push(request.headers[ConveneWeb.CONVENE_NO_HEARTBEAT_HEADER]);
            const socket = yield* request.upgrade;
            const writer = yield* socket.writer;
            const reader = yield* socket.reader;
            for (let received = 0; received < 2;)
              for (const frame of yield* reader.pull) {
                yield* writer.write(frame);
                received++;
              }
            yield* writer.write(new Socket.CloseEvent(4004, "native close"));
            return HttpServerResponse.empty();
          }),
        ),
      );
      const nativeContext = yield* Layer.build(
        HttpRouter.serve(routes, { disableListenLog: true }).pipe(
          Layer.provideMerge(authLayer),
          Layer.provideMerge(NodeHttpServer.layerTest),
        ),
      );
      const auth = Context.get(nativeContext, EnvironmentAuth.EnvironmentAuth);
      const server = Context.get(nativeContext, HttpServer.HttpServer);
      if (server.address._tag === "UnixPathAddress")
        return yield* Effect.die("Expected TCP test server");
      const webLayer = ConveneWeb.layer.pipe(
        Layer.provide(Layer.succeed(EnvironmentAuth.EnvironmentAuth, auth)),
        Layer.provide(Layer.succeed(HttpServer.HttpServer, server)),
        Layer.provide(FetchHttpClient.layer),
      );
      yield* Effect.scoped(
        Effect.gen(function* () {
          const webContext = yield* Layer.build(webLayer);
          const web = Context.get(webContext, ConveneWeb.ConveneWeb);
          const peer = {
            peerLink: true,
            method: "POST" as const,
            headers: [
              ["cookie", "owner"],
              ["authorization", "Bearer gateway"],
              ["x-c3-peer-authorization", "Bearer peer-only"],
              ["t3-mode-limit", "auto/default"],
            ] as const,
            body: Stream.empty,
          };
          assert.equal((yield* web.http({ ...peer, path: "/mcp" })).status, 204);
          assert.isTrue(yield* Effect.isFailure(web.http({ ...peer, path: "/api/upload" })));
          assert.lengthOf(yield* auth.listSessions(), 0);
          assert.isTrue(yield* web.extendUntil(72 * 3600000));
          const bytes = new Uint8Array([0, 1, 127, 128, 255]);
          for (let repeat = 0; repeat < 2; repeat++) {
            if (repeat === 1) {
              yield* TestClock.adjust("48 hours");
              assert.isTrue(yield* web.extendUntil(120 * 3600000));
              yield* TestClock.adjust("25 hours");
            }
            const response = yield* web.http({
              method: "POST",
              path: "/api/upload?name=native+file",
              headers: [
                ["cookie", "platform-cookie=private"],
                ["authorization", "Bearer platform-token"],
                ["Content-Type", "application/octet-stream"],
                [ConveneWeb.CONVENE_NO_HEARTBEAT_HEADER, "1"],
              ],
              body: Stream.make(bytes),
            });
            assert.equal(response.status, 201);
            assert.deepEqual(new Uint8Array(yield* response.arrayBuffer), bytes);
          }
          const sessions = yield* auth.listSessions();
          assert.equal(sessions.length, 1);
          assert.equal(sessions[0]?.subject, "convene-web");
          for (const noHeartbeat of [undefined, true]) {
            const socket = yield* web.websocket("/ws", null, noHeartbeat);
            const reader = yield* socket.reader;
            const writer = yield* socket.writer;
            yield* writer.write("native text");
            assert.deepEqual(yield* reader.pull, ["native text"]);
            yield* writer.write(bytes);
            assert.deepEqual(yield* reader.pull, [bytes]);
            const closed = yield* Effect.flip(reader.pull);
            assert.equal(closed.reason._tag, "SocketCloseError");
            if (closed.reason._tag === "SocketCloseError") assert.equal(closed.reason.code, 4004);
          }
          assert.deepEqual(upgrades, [undefined, "1"]);
          assert.isFalse(yield* web.extendUntil(90 * 3600000));
        }),
      );
      assert.deepEqual(yield* auth.listSessions(), []);
    }).pipe(
      Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      Effect.scoped,
      Effect.provide(TestClock.layer()),
    ),
);
