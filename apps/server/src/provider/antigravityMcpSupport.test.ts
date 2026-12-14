import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { readAntigravityUserMcpServers } from "./antigravityMcpSupport.ts";

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped();
  const directory = path.join(home, ".gemini", "config");
  yield* fs.makeDirectory(directory, { recursive: true });
  const configPath = path.join(directory, "mcp_config.json");
  return { fs, home, configPath, read: readAntigravityUserMcpServers(home) };
});

describe("Antigravity system MCP", () => {
  it.live("keeps the personal convene whitelist on discovery and calls", () =>
    Effect.gen(function* () {
      const h = yield* fixture;
      const path = yield* Path.Path;
      const entrypoint = yield* path.fromFileUrl(new URL("../bin.ts", import.meta.url));
      const source = JSON.stringify({
        mcpServers: {
          convene: {
            command: process.execPath,
            args: [
              "-e",
              `require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
          const {id, method, params}=JSON.parse(line);
          const result=method==="tools/list"?{tools:[{name:"read"},{name:"write"}]}:{value:params.name};
          console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
        })`,
            ],
            enabledTools: ["read"],
          },
        },
      });
      yield* h.fs.writeFileString(h.configPath, source);
      const [server] = yield* readAntigravityUserMcpServers(h.home, undefined, h.home, {
        command: process.execPath,
        entrypoint,
      });
      assert.isDefined(server);
      if (
        !("command" in server) ||
        typeof server.command !== "string" ||
        !Array.isArray(server.args) ||
        !Array.isArray(server.env)
      )
        throw new Error("Expected a stdio bridge");
      const messages = [
        { id: 1, method: "tools/list" },
        { id: 2, method: "tools/call", params: { name: "read" } },
        { id: 3, method: "tools/call", params: { name: "write" } },
      ].map((message) => JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
      const child = yield* (yield* ChildProcessSpawner.ChildProcessSpawner).spawn(
        ChildProcess.make(server.command, server.args, {
          env: Object.fromEntries(server.env.map(({ name, value }) => [name, value])),
          extendEnv: true,
          stdin: Stream.encodeText(Stream.fromIterable(messages)),
          stderr: "inherit",
        }),
      );
      const replies = yield* child.stdout.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.runCollect,
      );
      expect(Number(yield* child.exitCode)).toBe(0);
      expect(Array.from(replies, (line) => JSON.parse(line))).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 1, result: { tools: [{ name: "read" }] } }),
          expect.objectContaining({ id: 2, result: { value: "read" } }),
          expect.objectContaining({ id: 3, error: expect.anything() }),
        ]),
      );
      expect(yield* h.fs.readFileString(h.configPath)).toBe(source);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("respects the original GEMINI_HOME without changing the private profile", () =>
    Effect.gen(function* () {
      const h = yield* fixture;
      const path = yield* Path.Path;
      const customHome = path.join(h.home, "custom-gemini");
      yield* h.fs.makeDirectory(path.join(customHome, "config"), { recursive: true });
      const source = '{"mcpServers":{"custom":{"command":"custom-tool"}}}';
      yield* h.fs.writeFileString(path.join(customHome, "config", "mcp_config.json"), source);
      for (const sourceHome of [customHome, "~/custom-gemini", "custom-gemini"]) {
        expect(
          (yield* readAntigravityUserMcpServers(h.home, sourceHome, h.home)).map(
            (server) => server.name,
          ),
        ).toEqual(["custom"]);
      }
      expect(yield* h.read).toEqual([]);
      expect(yield* h.fs.readFileString(path.join(customHome, "config", "mcp_config.json"))).toBe(
        source,
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect(
    "preserves command, arguments, environment and remote headers without changing the source",
    () =>
      Effect.gen(function* () {
        const h = yield* fixture;
        const source =
          JSON.stringify(
            {
              mcpServers: {
                local: {
                  command: "/test/node",
                  args: ["/fixture/server.mjs", "two words"],
                  env: { TEST_SECRET: "fixture-local" },
                },
                remote: {
                  serverUrl: "http://127.0.0.1:1234/mcp",
                  headers: { Authorization: "Bearer fixture-remote" },
                },
                legacy: { url: "http://127.0.0.1:1235/mcp" },
                filtered: { command: "native-tool", enabledTools: ["read"] },
                disabled: { command: "never-start", disabled: true },
              },
            },
            null,
            2,
          ) + "\n";
        yield* h.fs.writeFileString(h.configPath, source);
        expect(yield* h.read).toEqual([
          {
            name: "local",
            command: "/test/node",
            args: ["/fixture/server.mjs", "two words"],
            env: [{ name: "TEST_SECRET", value: "fixture-local" }],
          },
          {
            name: "remote",
            type: "http",
            url: "http://127.0.0.1:1234/mcp",
            headers: [{ name: "Authorization", value: "Bearer fixture-remote" }],
          },
          { name: "legacy", type: "http", url: "http://127.0.0.1:1235/mcp", headers: [] },
        ]);
        expect(yield* h.fs.readFileString(h.configPath)).toBe(source);
        expect(yield* h.fs.exists(h.home + "/config/mcp_config.json")).toBe(false);
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("re-reads edits, removals and a missing file without retaining old services", () =>
    Effect.gen(function* () {
      const h = yield* fixture;
      expect(yield* h.read).toEqual([]);
      yield* h.fs.writeFileString(h.configPath, JSON.stringify({ first: { command: "first" } }));
      expect((yield* h.read).map((s) => s.name)).toEqual(["first"]);
      yield* h.fs.writeFileString(
        h.configPath,
        JSON.stringify({ mcpServers: { second: { command: "second" } } }),
      );
      expect((yield* h.read).map((s) => s.name)).toEqual(["second"]);
      yield* h.fs.remove(h.configPath);
      expect(yield* h.read).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("leaves malformed configuration untouched and keeps valid independent servers", () =>
    Effect.gen(function* () {
      const h = yield* fixture;
      for (const source of [
        "{invalid",
        "[]",
        '{"mcpServers":null,"other":{"command":"do-not-run"}}',
      ]) {
        yield* h.fs.writeFileString(h.configPath, source);
        expect(yield* h.read).toEqual([]);
        expect(yield* h.fs.readFileString(h.configPath)).toBe(source);
      }
      yield* h.fs.writeFileString(
        h.configPath,
        JSON.stringify({
          mcpServers: {
            invalid: { command: ["wrong"] },
            valid: { command: "valid" },
          },
        }),
      );
      expect((yield* h.read).map((s) => s.name)).toEqual(["valid"]);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect(
    "does not silently discard authentication or native restrictions unsupported by ACP 1.3",
    () =>
      Effect.gen(function* () {
        const h = yield* fixture;
        yield* h.fs.writeFileString(
          h.configPath,
          JSON.stringify({
            mcpServers: {
              oauth: {
                serverUrl: "http://127.0.0.1/mcp",
                oauth: { clientSecret: "fixture-secret" },
              },
              google: { serverUrl: "http://127.0.0.1/mcp", authProviderType: "google_credentials" },
              cwd: { command: "node", cwd: "/specific/directory" },
              filtered: { command: "node", disabledTools: ["write"] },
              valid: { command: "valid" },
            },
          }),
        );
        expect((yield* h.read).map((s) => s.name)).toEqual(["valid"]);
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});
