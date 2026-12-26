import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";

import { makeAcpMcpOverAcpBridge } from "./mcpOverAcpBridge.ts";

describe("AcpMcpOverAcpBridge", () => {
  it.effect("forwards authenticated MCP requests and closes the negotiated session", () =>
    Effect.gen(function* () {
      const initializeStarted = Promise.withResolvers<void>();
      const initializeResponse = Promise.withResolvers<void>();
      const listQueued = Promise.withResolvers<void>();
      const deleteStarted = Promise.withResolvers<void>();
      const deleteResponse = Promise.withResolvers<void>();
      const requests: Array<{
        readonly method: string;
        readonly headers: Headers;
        readonly body: unknown;
      }> = [];
      let deletes = 0;
      let initializes = 0;
      const bridge = yield* makeAcpMcpOverAcpBridge({
        servers: {
          "t3-code": {
            endpoint: "http://127.0.0.1:1/mcp",
            authorizationHeader: "Bearer bridge-test",
            toolExposure: "deferred-proxy",
          },
        },
        allocateConnectionId: Effect.succeed("connection-1"),
        fetchImplementation: async (_url, init) => {
          const method = init?.method ?? "GET";
          const headers = new Headers(init?.headers);
          const body = init?.body === undefined ? null : JSON.parse(String(init.body));
          requests.push({ method, headers, body });
          if (method === "DELETE") {
            if (++deletes > 1) return new Response(null, { status: 204 });
            deleteStarted.resolve();
            await deleteResponse.promise;
            return new Response(null, { status: 503 });
          }
          if (body === null || typeof body !== "object") return new Response(null, { status: 202 });
          const request = body as { readonly id?: unknown; readonly method?: unknown };
          if (request.method === "initialize") {
            initializes += 1;
            initializeStarted.resolve();
            await initializeResponse.promise;
          }
          if (request.method === "notifications/initialized") {
            return new Response(null, { status: 202 });
          }
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: request.id,
              result:
                request.method === "initialize"
                  ? {
                      protocolVersion: initializes === 1 ? "2025-06-18" : "2025-03-26",
                      capabilities: {},
                      serverInfo: {},
                    }
                  : { tools: [] },
            }),
            {
              headers: {
                "content-type": "application/json",
                "mcp-session-id": `session-${41 + initializes}`,
              },
            },
          );
        },
      });

      const connected = yield* bridge.connect({ serverId: "t3-code" });
      expect(connected).toEqual({ connectionId: "connection-1" });
      const initialize = yield* bridge
        .message({ connectionId: connected.connectionId, method: "initialize" })
        .pipe(Effect.forkChild);
      yield* Effect.promise(() => initializeStarted.promise);
      const list = yield* Effect.gen(function* () {
        listQueued.resolve();
        return yield* bridge.message({
          connectionId: connected.connectionId,
          method: "tools/list",
        });
      }).pipe(Effect.forkChild);
      yield* Effect.promise(() => listQueued.promise);
      initializeResponse.resolve();
      expect(yield* Fiber.join(initialize)).toMatchObject({ protocolVersion: "2025-06-18" });
      expect(yield* Fiber.join(list)).toEqual({ tools: [] });
      yield* bridge.notification({
        connectionId: connected.connectionId,
        method: "notifications/initialized",
      });
      // Re-initializing on the same connection starts a new MCP session.
      yield* bridge.message({ connectionId: connected.connectionId, method: "initialize" });
      // Calls during a close are refused; a rejected close restores the connection for a retry.
      const rejected = yield* bridge
        .disconnect({ connectionId: connected.connectionId })
        .pipe(Effect.flip, Effect.forkChild);
      yield* Effect.promise(() => deleteStarted.promise);
      const closing = yield* bridge
        .message({ connectionId: connected.connectionId, method: "tools/list" })
        .pipe(Effect.flip);
      expect(closing.message).toContain("Unknown MCP-over-ACP connection");
      deleteResponse.resolve();
      expect((yield* Fiber.join(rejected)).message).toContain("HTTP 503");
      yield* bridge.disconnect({ connectionId: connected.connectionId });
      expect(deletes).toBe(2);

      expect(requests[0]?.headers.get("authorization")).toBe("Bearer bridge-test");
      expect(requests[1]?.headers.get("mcp-session-id")).toBe("session-42");
      expect(requests[1]?.headers.get("mcp-protocol-version")).toBe("2025-06-18");
      expect(requests[1]?.headers.get("t3-tool-exposure")).toBe("deferred-proxy");
      const reinitialize = requests.filter(
        (request) => (request.body as { method?: unknown } | null)?.method === "initialize",
      )[1];
      expect(reinitialize?.headers.has("mcp-session-id")).toBe(false);
      expect(reinitialize?.headers.has("mcp-protocol-version")).toBe(false);
      expect(requests.at(-1)?.method).toBe("DELETE");
      expect(requests.at(-1)?.headers.get("mcp-session-id")).toBe("session-43");
      expect(requests.at(-1)?.headers.get("mcp-protocol-version")).toBe("2025-03-26");
    }),
  );

  it.effect(
    "routes project tools and fork credentials independently and disposes every connection",
    () =>
      Effect.gen(function* () {
        const requests: Array<{
          url: string;
          authorization: string | null;
          method: string;
          session: string | null;
          exposure: string | null;
        }> = [];
        let nextId = 0;
        const bridge = yield* makeAcpMcpOverAcpBridge({
          servers: {
            "source:t3-code": {
              endpoint: "http://127.0.0.1/t3",
              authorizationHeader: "Bearer builtin",
              toolExposure: "deferred-proxy",
            },
            "source:convene": {
              endpoint: "http://127.0.0.1/convene",
              authorizationHeader: "Bearer source",
            },
          },
          allocateConnectionId: Effect.sync(() => String(++nextId)),
          fetchImplementation: async (url, init) => {
            const headers = new Headers(init?.headers);
            const authorization = headers.get("authorization");
            requests.push({
              url,
              authorization,
              method: init?.method ?? "GET",
              session: headers.get("mcp-session-id"),
              exposure: headers.get("t3-tool-exposure"),
            });
            if (init?.method === "DELETE") return new Response(null, { status: 204 });
            const request = JSON.parse(String(init?.body)) as { id: number; method: string };
            const result =
              request.method === "initialize"
                ? { protocolVersion: "2025-06-18" }
                : request.method === "tools/list"
                  ? { tools: [{ name: "read", inputSchema: { type: "object" } }] }
                  : { content: [{ type: "text", text: authorization }] };
            return new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }), {
              headers: {
                "content-type": "application/json",
                "mcp-session-id": `session-${authorization}`,
              },
            });
          },
        });
        const builtin = yield* bridge.connect({ serverId: "source:t3-code" });
        const source = yield* bridge.connect({ serverId: "source:convene" });
        yield* bridge.registerServers({
          "target:convene": {
            endpoint: "http://127.0.0.1/convene",
            authorizationHeader: "Bearer target",
          },
        });
        const target = yield* bridge.connect({ serverId: "target:convene" });
        for (const connection of [builtin, source, target]) {
          yield* bridge.message({ ...connection, method: "initialize" });
          expect(yield* bridge.message({ ...connection, method: "tools/list" })).toMatchObject({
            tools: [{ name: "read" }],
          });
        }
        expect(
          yield* bridge.message({
            ...source,
            method: "tools/call",
            params: { name: "read", arguments: {} },
          }),
        ).toEqual({ content: [{ type: "text", text: "Bearer source" }] });
        expect(
          yield* bridge.message({
            ...target,
            method: "tools/call",
            params: { name: "read", arguments: {} },
          }),
        ).toEqual({ content: [{ type: "text", text: "Bearer target" }] });
        expect(
          requests
            .filter((entry) => entry.authorization === "Bearer builtin")
            .map((entry) => entry.exposure),
        ).toEqual(["deferred-proxy", "deferred-proxy"]);
        expect(
          requests
            .filter((entry) => entry.url.endsWith("/convene"))
            .every((entry) => entry.exposure === null),
        ).toBe(true);
        yield* bridge.dispose;
        expect(requests.filter((request) => request.method === "DELETE")).toEqual([
          {
            url: "http://127.0.0.1/t3",
            authorization: "Bearer builtin",
            method: "DELETE",
            session: "session-Bearer builtin",
            exposure: null,
          },
          {
            url: "http://127.0.0.1/convene",
            authorization: "Bearer source",
            method: "DELETE",
            session: "session-Bearer source",
            exposure: null,
          },
          {
            url: "http://127.0.0.1/convene",
            authorization: "Bearer target",
            method: "DELETE",
            session: "session-Bearer target",
            exposure: null,
          },
        ]);
        expect(
          yield* bridge.message({ ...target, method: "tools/list" }).pipe(Effect.flip),
        ).toMatchObject({ _tag: "AcpMcpOverAcpError" });
      }),
  );

  it.effect("aborts an in-flight HTTP request when the ACP call is interrupted", () =>
    Effect.gen(function* () {
      const started = Promise.withResolvers<AbortSignal>();
      const bridge = yield* makeAcpMcpOverAcpBridge({
        servers: {
          "t3-code": {
            endpoint: "http://127.0.0.1:1/mcp",
            authorizationHeader: "Bearer bridge-test",
          },
        },
        allocateConnectionId: Effect.succeed("connection-1"),
        fetchImplementation: (_url, init) => {
          if (!init?.signal) throw new Error("Missing cancellation signal");
          started.resolve(init.signal);
          return new Promise<Response>(() => {});
        },
      });
      const connected = yield* bridge.connect({ serverId: "t3-code" });
      const request = yield* bridge
        .message({ connectionId: connected.connectionId, method: "tools/list" })
        .pipe(Effect.forkChild);
      const signal = yield* Effect.promise(() => started.promise);
      yield* Fiber.interrupt(request);
      expect(signal.aborted).toBe(true);
    }),
  );

  it.effect("answers a call while a long call on the same connection is pending", () =>
    Effect.gen(function* () {
      const waitStarted = Promise.withResolvers<void>();
      const waitResponse = Promise.withResolvers<Response>();
      const reply = (id: unknown, result: unknown) =>
        new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), {
          headers: { "content-type": "application/json", "mcp-session-id": "session-42" },
        });
      const bridge = yield* makeAcpMcpOverAcpBridge({
        servers: {
          "t3-code": {
            endpoint: "http://127.0.0.1:1/mcp",
            authorizationHeader: "Bearer bridge-test",
          },
        },
        allocateConnectionId: Effect.succeed("connection-1"),
        fetchImplementation: (_url, init) => {
          const request = JSON.parse(String(init?.body)) as {
            readonly id?: unknown;
            readonly method?: unknown;
          };
          if (request.method === "initialize") {
            return Promise.resolve(reply(request.id, { protocolVersion: "2025-06-18" }));
          }
          if (request.method === "tools/call") {
            waitStarted.resolve();
            return waitResponse.promise;
          }
          return Promise.resolve(reply(request.id, { tools: [] }));
        },
      });
      const { connectionId } = yield* bridge.connect({ serverId: "t3-code" });
      yield* bridge.message({ connectionId, method: "initialize" });

      const wait = yield* bridge
        .message({ connectionId, method: "tools/call", params: { name: "t3_thread_wait" } })
        .pipe(Effect.forkChild);
      yield* Effect.promise(() => waitStarted.promise);
      expect(yield* bridge.message({ connectionId, method: "tools/list" })).toEqual({ tools: [] });

      waitResponse.resolve(reply(2, { content: [] }));
      expect(yield* Fiber.join(wait)).toEqual({ content: [] });
    }),
  );

  it.effect("closes all MCP sessions within one disconnect timeout during runtime cleanup", () =>
    Effect.gen(function* () {
      const deleteStarted = Promise.withResolvers<void>();
      const deleteResponse = Promise.withResolvers<Response>();
      const deleteSignals: AbortSignal[] = [];
      let nextConnectionId = 0;
      const bridge = yield* makeAcpMcpOverAcpBridge({
        servers: {
          "t3-code": {
            endpoint: "http://127.0.0.1:1/mcp",
            authorizationHeader: "Bearer bridge-test",
          },
        },
        allocateConnectionId: Effect.sync(() => `connection-${++nextConnectionId}`),
        fetchImplementation: (_url, init) => {
          if (init?.method === "DELETE") {
            if (!init.signal) throw new Error("Missing cancellation signal");
            deleteSignals.push(init.signal);
            deleteStarted.resolve();
            return deleteResponse.promise;
          }
          const request = JSON.parse(String(init?.body)) as { readonly id: number };
          return Promise.resolve(
            new Response(
              JSON.stringify({
                jsonrpc: "2.0",
                id: request.id,
                result: { protocolVersion: "2025-06-18" },
              }),
              {
                headers: {
                  "content-type": "application/json",
                  "mcp-session-id": `session-${nextConnectionId}`,
                },
              },
            ),
          );
        },
      });
      for (let index = 0; index < 16; index++) {
        const { connectionId } = yield* bridge.connect({ serverId: "t3-code" });
        yield* bridge.message({ connectionId, method: "initialize" });
      }
      const scope = yield* Scope.make();
      yield* Scope.addFinalizer(scope, bridge.dispose);
      const closing = yield* Scope.close(scope, Exit.void).pipe(Effect.forkChild);
      yield* Effect.gen(function* () {
        yield* Effect.promise(() => deleteStarted.promise);
        yield* TestClock.adjust("5 seconds");
        expect(closing.pollUnsafe(), "All sessions must close within one timeout").toBeDefined();
        expect(deleteSignals).toHaveLength(16);
        expect(deleteSignals.every((signal) => signal.aborted)).toBe(true);
      }).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            deleteResponse.resolve(new Response(null, { status: 204 }));
            yield* Fiber.join(closing);
          }),
        ),
      );
    }),
  );

  it.effect("rejects unknown servers, connections, and oversized messages", () =>
    Effect.gen(function* () {
      const bridge = yield* makeAcpMcpOverAcpBridge({
        servers: {
          "t3-code": {
            endpoint: "http://127.0.0.1:1/mcp",
            authorizationHeader: "Bearer bridge-test",
          },
        },
        allocateConnectionId: Effect.succeed("connection-1"),
        fetchImplementation: () => Promise.resolve(new Response(null, { status: 202 })),
      });

      expect(yield* bridge.connect({ serverId: "other" }).pipe(Effect.flip)).toMatchObject({
        _tag: "AcpMcpOverAcpError",
      });
      expect(
        yield* bridge.message({ connectionId: "missing", method: "tools/list" }).pipe(Effect.flip),
      ).toMatchObject({ _tag: "AcpMcpOverAcpError" });

      const connected = yield* bridge.connect({ serverId: "t3-code" });
      const failure = yield* bridge
        .message({
          connectionId: connected.connectionId,
          method: "tools/call",
          params: { payload: "x".repeat(8 * 1024 * 1024) },
        })
        .pipe(Effect.flip);
      expect(failure.message).toContain("exceeds 8 MiB");
    }),
  );
});
