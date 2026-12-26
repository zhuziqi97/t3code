// oxlint-disable effecttsgo/node-builtin-import -- in-memory PassThrough streams stand in for the bridge's stdio
import * as NodeStream from "node:stream";

import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { vi } from "vite-plus/test";

import { mcpToolSession, runAcpMcpCliFastPath, runAcpMcpStdioBridge } from "./AcpMcpStdioBridge.ts";

function makeHarness(
  responder: (request: Request) => Promise<Response> | Response,
  input = new NodeStream.PassThrough(),
  onWrite?: () => void,
  antigravityToolList?: "convene" | "t3-code",
) {
  const written: Array<string> = [];
  const requests: Array<{ readonly headers: Headers; readonly body: string }> = [];
  const bridge = runAcpMcpStdioBridge({
    endpoint: "http://127.0.0.1:1/mcp",
    authorization: "Bearer bridge-test",
    input,
    ...(antigravityToolList === undefined ? {} : { antigravityToolList }),
    output: {
      write: (chunk: string) => {
        written.push(chunk);
        onWrite?.();
      },
    },
    fetchImplementation: async (_url, init) => {
      const request = new Request("http://127.0.0.1:1/mcp", init);
      requests.push({ headers: request.headers, body: String(init?.body ?? "") });
      return responder(request);
    },
  });
  return { input, written, requests, bridge };
}

describe("AcpMcpStdioBridge", () => {
  it("prints structured results once in the terminal while retaining other content and errors", async () => {
    const originalEnvironment = process.env;
    using _environment = {
      [Symbol.dispose]: () => {
        process.env = originalEnvironment;
      },
    };
    process.env = {
      ...originalEnvironment,
      T3_ACP_MCP_ENDPOINT: "http://127.0.0.1:1/mcp",
      T3_ACP_MCP_AUTHORIZATION: "Bearer bridge-test",
    };
    const structuredContent = { taskId: "task-1", status: "failed" };
    const explanation = { type: "text", text: "The command failed." };
    const image = { type: "image", data: "image-data", mimeType: "image/png" };
    const result = {
      structuredContent,
      content: [{ type: "text", text: JSON.stringify(structuredContent) }, explanation, image],
      isError: true,
    };
    using fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      const message = JSON.parse(String(init?.body)) as { id?: string; method: string };
      if (message.method === "notifications/initialized") {
        return new Response(null, { status: 202 });
      }
      return Response.json(
        {
          jsonrpc: "2.0",
          id: message.id,
          result: message.method === "initialize" ? { protocolVersion: "2025-06-18" } : result,
        },
        { headers: { "mcp-session-id": "session-42" } },
      );
    });
    using output = vi.spyOn(process.stdout, "write").mockReturnValue(true);

    await runAcpMcpCliFastPath("acp-mcp-call", ["task_status", '{"taskId":"task-1"}']);

    expect(output).toHaveBeenCalledExactlyOnceWith(
      `${JSON.stringify({ ...result, content: [explanation, image] })}\n`,
    );
    expect(fetch).toHaveBeenLastCalledWith(
      "http://127.0.0.1:1/mcp",
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("reads the arguments from stdin when given -", async () => {
    const originalEnvironment = process.env;
    using _environment = {
      [Symbol.dispose]: () => {
        process.env = originalEnvironment;
      },
    };
    process.env = {
      ...originalEnvironment,
      T3_ACP_MCP_ENDPOINT: "http://127.0.0.1:1/mcp",
      T3_ACP_MCP_AUTHORIZATION: "Bearer bridge-test",
    };
    const calls: Array<unknown> = [];
    using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      const message = JSON.parse(String(init?.body)) as {
        id?: string;
        method: string;
        params?: unknown;
      };
      if (message.method === "notifications/initialized") {
        return new Response(null, { status: 202 });
      }
      if (message.method === "tools/call") calls.push(message.params);
      return Response.json({
        jsonrpc: "2.0",
        id: message.id,
        result:
          message.method === "initialize" ? { protocolVersion: "2025-06-18" } : { content: [] },
      });
    });
    using _output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    using _stdin = vi
      .spyOn(process, "stdin", "get")
      .mockReturnValue(
        NodeStream.Readable.from(['{"task":"say \\"hi\\"",', '"mode":"async"}\r\n']) as never,
      );

    await runAcpMcpCliFastPath("acp-mcp-call", ["delegate_task", "-"]);

    expect(calls).toEqual([
      { name: "delegate_task", arguments: { task: 'say "hi"', mode: "async" } },
    ]);
  });

  it("reports a failed tool call as one stderr line and a nonzero exit, not a thrown stack", async () => {
    const originalEnvironment = process.env;
    const originalExitCode = process.exitCode;
    using _environment = {
      [Symbol.dispose]: () => {
        process.env = originalEnvironment;
        process.exitCode = originalExitCode;
      },
    };
    process.env = {
      ...originalEnvironment,
      T3_ACP_MCP_ENDPOINT: "http://127.0.0.1:1/mcp",
      T3_ACP_MCP_AUTHORIZATION: "Bearer bridge-test",
    };
    using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      const message = JSON.parse(String(init?.body)) as { id?: string; method: string };
      if (message.method === "notifications/initialized") {
        return new Response(null, { status: 202 });
      }
      return Response.json(
        message.method === "initialize"
          ? { jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-06-18" } }
          : {
              jsonrpc: "2.0",
              id: message.id,
              error: { code: -32602, message: "Tool 'memory_retain' not found" },
            },
      );
    });
    using _output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    using errors = vi.spyOn(process.stderr, "write").mockReturnValue(true);

    await expect(
      runAcpMcpCliFastPath("acp-mcp-call", ["memory_retain", "{}"]),
    ).resolves.toBeUndefined();

    expect(process.exitCode).toBe(1);
    expect(errors).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("Tool 'memory_retain' not found"),
    );
    expect(errors.mock.calls[0]?.[0]).toContain("tools of other MCP servers are not served here");
  });

  it.effect("forwards requests and replays the session id and protocol version", () =>
    Effect.gen(function* () {
      const { input, written, requests, bridge } = makeHarness((request) => {
        const body = JSON.parse(String(requests.at(-1)?.body ?? "{}")) as { id?: number };
        void request;
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id ?? null,
            result: body.id === 1 ? { protocolVersion: "2025-06-18" } : { ok: true },
          }),
          {
            status: 200,
            headers: { "content-type": "application/json", "mcp-session-id": "session-42" },
          },
        );
      });
      const fiber = yield* Effect.forkChild(bridge);

      input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" })}\n`);
      input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);
      input.end();
      yield* Fiber.join(fiber);

      expect(written).toHaveLength(2);
      expect(JSON.parse(written[0]!)).toMatchObject({ id: 1 });
      expect(JSON.parse(written[1]!)).toMatchObject({ id: 2, result: { ok: true } });
      expect(requests[0]?.headers.get("authorization")).toBe("Bearer bridge-test");
      expect(requests[1]?.headers.get("mcp-session-id")).toBe("session-42");
      expect(requests[1]?.headers.get("mcp-protocol-version")).toBe("2025-06-18");
    }),
  );

  it.effect("drops the prior session id and protocol version when the client re-initializes", () =>
    Effect.gen(function* () {
      const replies = new Map([1, 2, 3, 4].map((id) => [id, Promise.withResolvers<void>()]));
      const input = new NodeStream.PassThrough();
      const headers = new Map<number, Headers>();
      const fiber = yield* Effect.forkChild(
        runAcpMcpStdioBridge({
          endpoint: "http://127.0.0.1:1/mcp",
          authorization: "Bearer bridge-test",
          input,
          output: { write: (chunk) => replies.get(JSON.parse(chunk).id)?.resolve() },
          fetchImplementation: async (_url, init) => {
            const { id } = JSON.parse(String(init?.body)) as { id: number };
            headers.set(id, new Request("http://127.0.0.1:1/mcp", init).headers);
            const [session, version] =
              id < 3 ? ["session-1", "2025-06-18"] : ["session-2", "2025-03-26"];
            return Response.json(
              { jsonrpc: "2.0", id, result: { protocolVersion: version } },
              { headers: { "mcp-session-id": session } },
            );
          },
        }),
      );
      for (const [id, method] of [
        [1, "initialize"],
        [2, "tools/list"],
        [3, "initialize"],
        [4, "tools/list"],
      ] as const) {
        input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method })}\n`);
        yield* Effect.promise(() => replies.get(id)!.promise);
      }
      input.end();
      yield* Fiber.join(fiber);

      // MCP rejects an initialize that carries a session id.
      expect(headers.get(3)?.has("mcp-session-id")).toBe(false);
      expect(headers.get(3)?.has("mcp-protocol-version")).toBe(false);
      expect(headers.get(4)?.get("mcp-session-id")).toBe("session-2");
      expect(headers.get(4)?.get("mcp-protocol-version")).toBe("2025-03-26");
    }),
  );

  it.effect.each(["convene", "t3-code", undefined] as const)(
    "compacts only the combined AGY catalog selected by %s",
    (catalog) =>
      Effect.gen(function* () {
        const inputSchema = {
          type: "object",
          properties: {
            path: { type: "string", pattern: "^root/fixture/", description: "full path guidance" },
            content: { type: "string", description: "full content guidance" },
          },
          required: ["path", "content"],
          additionalProperties: false,
        };
        const tools = ["create_doc", "update_doc", "html_render", "read_resource"].map((name) => ({
          name,
          description: "original " + name,
          inputSchema,
        }));
        const { input, written, requests, bridge } = makeHarness(
          async (request) => {
            const { id, method } = (await request.json()) as { id: number; method: string };
            return Response.json({
              jsonrpc: "2.0",
              id,
              result: method === "tools/list" ? { tools, nextCursor: "more" } : { tools },
            });
          },
          undefined,
          undefined,
          catalog,
        );
        const fiber = yield* Effect.forkChild(bridge);
        const args = { path: "root/fixture/docs/probe.md", content: "temporary" };
        for (const request of [
          { id: 1, method: "tools/list" },
          { id: 2, method: "tools/call", params: { name: "create_doc", arguments: args } },
        ]) {
          input.write(JSON.stringify({ jsonrpc: "2.0", ...request }) + "\n");
        }
        input.end();
        yield* Fiber.join(fiber);

        const replies = new Map(
          written.map((line) => {
            const reply = JSON.parse(line) as {
              id: number;
              result: { tools: typeof tools; nextCursor?: string };
            };
            return [reply.id, reply.result];
          }),
        );
        const listing = replies.get(1);
        expect(listing?.nextCursor).toBe("more");
        expect(listing?.tools.map((tool) => tool.name)).toEqual(tools.map((tool) => tool.name));
        listing?.tools.forEach((tool, i) => {
          if (catalog === "convene" && (tool.name === "create_doc" || tool.name === "update_doc")) {
            expect(tool.description).toContain("owner/project/module");
            expect(tool.inputSchema).toEqual({
              ...inputSchema,
              properties: {
                path: { type: "string", pattern: "^root/fixture/" },
                content: { type: "string" },
              },
            });
          } else if (catalog === "t3-code" && tool.name === "html_render") {
            expect(tool.description).toContain("html_preview");
            expect(tool.inputSchema).toEqual(inputSchema);
          } else {
            expect(tool).toEqual(tools[i]);
          }
        });
        expect(replies.get(2)?.tools).toEqual(tools);
        expect(
          JSON.parse(requests.find(({ body }) => JSON.parse(body).id === 2)!.body).params,
        ).toEqual({
          name: "create_doc",
          arguments: args,
        });
      }),
  );

  const statelessMeta = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientCapabilities": {},
    "io.modelcontextprotocol/clientInfo": { name: "antigravity-client", version: "v1.0.0" },
  };

  it.effect("routes stateless discovery, notifications and tool calls over HTTP", () =>
    Effect.gen(function* () {
      const discoveryWritten = yield* Deferred.make<void>();
      const { input, requests, written, bridge } = makeHarness(
        async (request) => {
          const { id, method } = (await request.json()) as { id?: number; method: string };
          if (
            request.headers.get("mcp-protocol-version") !== "2026-07-28" ||
            request.headers.get("mcp-method") !== method ||
            request.headers.has("mcp-session-id")
          ) {
            return new Response(null, { status: 400 });
          }
          if (id === undefined) return new Response(null, { status: 202 });
          return Response.json({ jsonrpc: "2.0", id, result: {} });
        },
        new NodeStream.PassThrough(),
        () => Deferred.doneUnsafe(discoveryWritten, Effect.void),
      );
      const fiber = yield* Effect.forkChild(bridge);
      const discovery = JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "server/discover",
        params: { _meta: statelessMeta },
      });
      input.write(discovery + "\n");
      yield* Deferred.await(discoveryWritten);

      const notification = JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/roots/list_changed",
      });
      const call = JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { _meta: statelessMeta, name: "create_doc", arguments: { path: "draft.md" } },
      });
      input.end([notification, call, ""].join("\n"));
      yield* Fiber.join(fiber);

      expect(written.map((chunk) => JSON.parse(chunk))).toEqual([
        { jsonrpc: "2.0", id: 1, result: {} },
        { jsonrpc: "2.0", id: 2, result: {} },
      ]);
      expect(
        requests.map(({ body, headers }) => [
          body,
          headers.get("mcp-method"),
          headers.get("mcp-name"),
        ]),
      ).toEqual([
        [discovery, "server/discover", null],
        [notification, "notifications/roots/list_changed", null],
        [call, "tools/call", "create_doc"],
      ]);
      expect(requests[1]?.headers.get("mcp-protocol-version")).toBe("2026-07-28");
    }),
  );

  it.effect("starts legacy fallback without the rejected discovery session id", () =>
    Effect.gen(function* () {
      const discoveryWritten = yield* Deferred.make<void>();
      const { input, requests, written, bridge } = makeHarness(
        async (request) => {
          const { id, method } = (await request.json()) as { id: number; method: string };
          if (method === "server/discover") {
            return new Response(null, {
              status: 400,
              headers: { "mcp-session-id": "rejected-session" },
            });
          }
          if (method === "initialize") {
            if (request.headers.has("mcp-session-id")) return new Response(null, { status: 404 });
            return Response.json(
              { jsonrpc: "2.0", id, result: { protocolVersion: "2025-11-25" } },
              { headers: { "mcp-session-id": "legacy-session" } },
            );
          }
          return Response.json({ jsonrpc: "2.0", id, result: { tools: [] } });
        },
        new NodeStream.PassThrough(),
        () => Deferred.doneUnsafe(discoveryWritten, Effect.void),
      );
      const fiber = yield* Effect.forkChild(bridge);
      input.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "server/discover",
          params: { _meta: statelessMeta },
        }) + "\n",
      );
      yield* Deferred.await(discoveryWritten);

      input.end(
        [
          JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "initialize",
            params: { protocolVersion: "2025-11-25" },
          }),
          JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
          "",
        ].join("\n"),
      );
      yield* Fiber.join(fiber);

      expect(written.map((chunk) => JSON.parse(chunk))).toEqual([
        { jsonrpc: "2.0", id: 1, error: { code: -32603, message: expect.stringContaining("400") } },
        { jsonrpc: "2.0", id: 2, result: { protocolVersion: "2025-11-25" } },
        { jsonrpc: "2.0", id: 3, result: { tools: [] } },
      ]);
      expect(requests[1]?.headers.get("mcp-session-id")).toBeNull();
      expect(requests[2]?.headers.get("mcp-session-id")).toBe("legacy-session");
      expect(requests[2]?.headers.get("mcp-protocol-version")).toBe("2025-11-25");
    }),
  );

  it.effect("acknowledges notifications silently and synthesizes errors for failed requests", () =>
    Effect.gen(function* () {
      let call = 0;
      const { input, written, bridge } = makeHarness(() => {
        call += 1;
        return call === 1
          ? new Response(null, { status: 202 })
          : new Response("upstream broke", { status: 500 });
      });
      const fiber = yield* Effect.forkChild(bridge);

      input.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
      input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" })}\n`);
      input.end();
      yield* Fiber.join(fiber);

      expect(written).toHaveLength(1);
      expect(JSON.parse(written[0]!)).toMatchObject({
        id: 3,
        error: { code: -32603 },
      });
    }),
  );

  it.effect("forwards SSE messages before the HTTP response closes", () =>
    Effect.gen(function* () {
      let resolveResponseController!: (
        controller: ReadableStreamDefaultController<Uint8Array>,
      ) => void;
      const responseControllerReady = new Promise<ReadableStreamDefaultController<Uint8Array>>(
        (resolve) => {
          resolveResponseController = resolve;
        },
      );
      let firstWrite: (() => void) | undefined;
      const firstWritten = new Promise<void>((resolve) => {
        firstWrite = resolve;
      });
      const input = new NodeStream.PassThrough();
      const written: Array<string> = [];
      const fiber = yield* Effect.forkChild(
        runAcpMcpStdioBridge({
          endpoint: "http://127.0.0.1:1/mcp",
          authorization: "Bearer bridge-test",
          input,
          output: {
            write: (chunk) => {
              written.push(chunk);
              firstWrite?.();
            },
          },
          fetchImplementation: async () =>
            new Response(
              new ReadableStream<Uint8Array>({
                start: (controller) => {
                  resolveResponseController(controller);
                },
              }),
              { headers: { "content-type": "text/event-stream" } },
            ),
        }),
      );

      input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call" })}\n`);
      const responseController = yield* Effect.promise(() => responseControllerReady);
      responseController.enqueue(
        new TextEncoder().encode(
          'data: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}\n\n',
        ),
      );
      yield* Effect.promise(() => firstWritten);
      expect(JSON.parse(written[0]!)).toMatchObject({ method: "notifications/progress" });

      responseController.enqueue(
        new TextEncoder().encode('data: {"jsonrpc":"2.0","id":7,"result":{}}\n\n'),
      );
      responseController.close();
      input.end();
      yield* Fiber.join(fiber);
      expect(written).toHaveLength(2);
    }),
  );

  it.effect.each(["tools/call", "initialize"] as const)(
    "forwards client responses while an SSE %s request is open",
    (method) =>
      Effect.gen(function* () {
        let responseController: ReadableStreamDefaultController<Uint8Array> | undefined;
        let serverRequestWritten: (() => void) | undefined;
        const serverRequestReachedClient = new Promise<void>((resolve) => {
          serverRequestWritten = resolve;
        });
        const serverMethod = method === "initialize" ? "ping" : "elicitation/create";
        const clientResult = method === "initialize" ? {} : { action: "accept" };
        let replySessionId: string | null = null;
        const input = new NodeStream.PassThrough();
        const written: Array<string> = [];
        const fiber = yield* Effect.forkChild(
          runAcpMcpStdioBridge({
            endpoint: "http://127.0.0.1:1/mcp",
            authorization: "Bearer bridge-test",
            input,
            output: {
              write: (chunk) => {
                written.push(chunk);
                if (JSON.parse(chunk).id === "server-request-1") serverRequestWritten?.();
              },
            },
            fetchImplementation: async (_url, init) => {
              const body = JSON.parse(String(init?.body ?? "{}")) as {
                readonly id?: unknown;
                readonly method?: unknown;
                readonly result?: unknown;
              };
              if (body.method === method) {
                return new Response(
                  new ReadableStream<Uint8Array>({
                    start: (controller) => {
                      responseController = controller;
                      controller.enqueue(
                        new TextEncoder().encode(
                          "data: " +
                            JSON.stringify({
                              jsonrpc: "2.0",
                              id: "server-request-1",
                              method: serverMethod,
                            }) +
                            "\n\n",
                        ),
                      );
                    },
                  }),
                  {
                    headers: {
                      "content-type": "text/event-stream",
                      ...(method === "initialize" ? { "mcp-session-id": "legacy-session" } : {}),
                    },
                  },
                );
              }
              expect(body).toMatchObject({ id: "server-request-1", result: clientResult });
              replySessionId = new Headers(init?.headers).get("mcp-session-id");
              const result = method === "initialize" ? { protocolVersion: "2025-11-25" } : {};
              responseController?.enqueue(
                new TextEncoder().encode(
                  "data: " + JSON.stringify({ jsonrpc: "2.0", id: 7, result }) + "\n\n",
                ),
              );
              responseController?.close();
              return new Response(null, { status: 202 });
            },
          }),
        );

        input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 7, method })}\n`);
        yield* Effect.promise(() => serverRequestReachedClient);
        input.write(
          `${JSON.stringify({ jsonrpc: "2.0", id: "server-request-1", result: clientResult })}\n`,
        );
        input.end();
        yield* Fiber.join(fiber);

        expect(replySessionId).toBe(method === "initialize" ? "legacy-session" : null);
        expect(written.map((line) => JSON.parse(line).id)).toEqual(["server-request-1", 7]);
      }),
  );

  it.effect("answers a server ping that arrives before the tool result on its SSE stream", () =>
    Effect.gen(function* () {
      const sent: Array<{ id?: unknown; method?: string; result?: unknown }> = [];
      const result = yield* mcpToolSession({
        endpoint: "http://127.0.0.1:1/mcp",
        authorization: "Bearer bridge-test",
        clientName: "t3-code-acp-cli",
        fetchImplementation: async (_url, init) => {
          if (init?.method === "DELETE") return new Response(null, { status: 204 });
          const message = JSON.parse(String(init?.body)) as (typeof sent)[number];
          sent.push(message);
          if (message.method === "initialize") {
            return Response.json(
              { jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-06-18" } },
              { headers: { "mcp-session-id": "session-42" } },
            );
          }
          if (message.method !== "tools/call") return new Response(null, { status: 202 });
          const ping = { jsonrpc: "2.0", id: "server-ping", method: "ping" };
          const reply = { jsonrpc: "2.0", id: message.id, result: { content: [] } };
          return new Response(
            `data: ${JSON.stringify(ping)}\n\ndata: ${JSON.stringify(reply)}\n\n`,
            { headers: { "content-type": "text/event-stream" } },
          );
        },
      }).pipe(
        Effect.flatMap((session) => session.call("orchestrator_capabilities", {})),
        Effect.scoped,
      );

      expect(result).toEqual({ content: [] });
      expect(sent).toContainEqual({ jsonrpc: "2.0", id: "server-ping", result: {} });
    }),
  );

  it.effect("keeps the server's JSON-RPC error on a failed tool call", () =>
    Effect.gen(function* () {
      const rpcError = { code: -32602, message: "Tool 't3_feedback' not found" };
      const error = yield* mcpToolSession({
        endpoint: "http://127.0.0.1:1/mcp",
        authorization: "Bearer bridge-test",
        clientName: "t3-thread-cli",
        fetchImplementation: async (_url, init) => {
          if (init?.method === "DELETE") return new Response(null, { status: 204 });
          const message = JSON.parse(String(init?.body)) as { id?: unknown; method?: string };
          if (message.method === "initialize") {
            return Response.json({ jsonrpc: "2.0", id: message.id, result: {} });
          }
          if (message.method !== "tools/call") return new Response(null, { status: 202 });
          return Response.json({ jsonrpc: "2.0", id: message.id, error: rpcError });
        },
      }).pipe(
        Effect.flatMap((session) => session.call("t3_feedback", {})),
        Effect.scoped,
        Effect.asVoid,
        Effect.flip,
      );

      expect(error.rpcError).toEqual(rpcError);
    }),
  );
});
