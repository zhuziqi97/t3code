import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type { runAcpMcpStdioBridge } from "../mcp/AcpMcpStdioBridge.ts";
import { personalMcpConfig } from "./antigravityMcpSupport.ts";

const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

// ACP cannot express enabledTools. This bridge belongs to one personal session;
// the shared AGY profile must never start a competing server for a paired project.
export async function runPersonalMcp(httpBridge: typeof runAcpMcpStdioBridge) {
  const config = Schema.decodeUnknownSync(personalMcpConfig)(process.env.T3_AGY_PERSONAL_MCP);
  delete process.env.T3_AGY_PERSONAL_MCP;
  delete process.env.ELECTRON_RUN_AS_NODE;
  const allowed = new Set<unknown>(config.enabledTools);
  const lists = new Set<unknown>();
  const input = Stream.fromAsyncIterable(process.stdin, () => new Error("MCP input failed")).pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.filter((line) => {
      if (!line.trim()) return false;
      const { id, method, params } = decode(line);
      if (method === "tools/list") lists.add(id);
      if (
        method !== "tools/call" ||
        (params && typeof params === "object" && "name" in params && allowed.has(params.name))
      )
        return true;
      process.stdout.write(
        encode({ jsonrpc: "2.0", id, error: { code: -32602, message: "Tool is not enabled." } }) +
          "\n",
      );
      return false;
    }),
    Stream.map((line) => line + "\n"),
  );
  const write = (line: string) => {
    if (!line.trim()) return;
    const message = decode(line);
    const result = message.result;
    if (
      ("result" in message || "error" in message) &&
      lists.delete(message.id) &&
      result &&
      typeof result === "object" &&
      "tools" in result &&
      Array.isArray(result.tools)
    ) {
      const tools = result.tools.filter((tool) => allowed.has(tool.name));
      process.stdout.write(encode({ ...message, result: { ...result, tools } }) + "\n");
    } else process.stdout.write(line.trimEnd() + "\n");
  };
  const command = config.command;
  if (command !== undefined) {
    return Effect.runPromise(
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const child = yield* spawner.spawn(
          ChildProcess.make(command, config.args ?? [], {
            env: config.env ?? {},
            extendEnv: true,
            stdin: Stream.encodeText(input).pipe(Stream.orDie),
            stderr: "inherit",
          }),
        );
        yield* child.stdout.pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.runForEach((line) => Effect.sync(() => write(line))),
        );
        process.exitCode = Number(yield* child.exitCode);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );
  }
  const endpoint = config.serverUrl ?? config.url;
  if (!endpoint) throw new Error("Missing personal MCP address.");
  return Effect.runPromise(
    httpBridge({
      endpoint,
      authorization: config.headers ?? {},
      input: Stream.toAsyncIterable(input),
      output: { write },
    }),
  );
}
