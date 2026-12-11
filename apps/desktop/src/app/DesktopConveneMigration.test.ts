// @effect-diagnostics nodeBuiltinImport:off - Real files and SQLite locks exercise the synchronous Electron migration.
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expect, it, vi } from "vite-plus/test";

import { archivePreviousConveneState, migrateConveneHome } from "./DesktopConveneMigration.ts";

vi.mock("node:fs", { spy: true });

function fixture() {
  const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-convene-migration-"));
  const source = NodePath.join(home, ".convene-code", "userdata");
  const target = NodePath.join(home, ".c3-code", "userdata");
  const profiles = NodePath.join(home, "profiles");
  NodeFS.mkdirSync(source, { recursive: true });
  NodeFS.mkdirSync(profiles);
  return {
    home,
    source,
    target,
    profiles,
    [Symbol.dispose]() {
      NodeFS.rmSync(home, { recursive: true, force: true });
    },
  };
}

it("keeps the live data, native profile and Git checkout paths through a restart", () => {
  using f = fixture();
  using sourceDb = new NodeSqlite.DatabaseSync(NodePath.join(f.source, "statev2.sqlite"));
  sourceDb.exec(
    "PRAGMA journal_mode=WAL; CREATE TABLE projects (id TEXT); INSERT INTO projects VALUES ('old-project');",
  );
  const worktrees = NodePath.join(f.home, ".convene-code", "worktrees");
  NodeFS.mkdirSync(NodePath.join(worktrees, "current"), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(worktrees, "current", "unsaved.txt"), "work in progress");
  const oldSettings =
    '{\n  // Keep the existing setting\n  "responseStreamingMode": "paragraph",\n}';
  NodeFS.writeFileSync(NodePath.join(f.source, "settings.json"), oldSettings);
  NodeFS.mkdirSync(NodePath.join(f.source, "attachments"));
  NodeFS.writeFileSync(NodePath.join(f.source, "attachments", "original.txt"), "attachment");
  NodeFS.writeFileSync(NodePath.join(f.source, "server-runtime.json"), "old endpoint");
  const oldProfile = NodePath.join(f.profiles, "t3code-convene-v2");
  NodeFS.mkdirSync(NodePath.join(oldProfile, "GPUCache"), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(oldProfile, "Local State"), "test native credentials");

  expect(migrateConveneHome(f.home, f.profiles).status).toBe("migrated");
  using migratedDb = new NodeSqlite.DatabaseSync(NodePath.join(f.target, "statev2.sqlite"), {
    readOnly: true,
  });
  expect(migratedDb.prepare("SELECT id FROM projects").get()).toEqual({ id: "old-project" });
  expect(NodeFS.readFileSync(NodePath.join(f.target, "attachments", "original.txt"), "utf8")).toBe(
    "attachment",
  );
  expect(NodeFS.existsSync(NodePath.join(f.target, "server-runtime.json"))).toBe(false);
  expect(NodeFS.existsSync(NodePath.join(f.target, "server-owner.sqlite"))).toBe(false);
  expect(JSON.parse(NodeFS.readFileSync(NodePath.join(f.target, "settings.json"), "utf8"))).toEqual(
    {
      responseStreamingMode: "paragraph",
      previousWorktreesDirectories: [worktrees],
    },
  );
  expect(NodeFS.readFileSync(NodePath.join(f.source, "settings.json"), "utf8")).toBe(oldSettings);
  expect(NodeFS.readFileSync(NodePath.join(worktrees, "current", "unsaved.txt"), "utf8")).toBe(
    "work in progress",
  );
  expect(NodeFS.readFileSync(NodePath.join(f.profiles, "c3-code", "Local State"), "utf8")).toBe(
    "test native credentials",
  );
  expect(NodeFS.existsSync(NodePath.join(f.profiles, "c3-code", "GPUCache"))).toBe(false);
  expect(migrateConveneHome(f.home, f.profiles).status).toBe("nothing-to-migrate");
  archivePreviousConveneState(f.home);
  const archive = NodePath.join(f.home, ".convene-code-rollback", "userdata");
  expect(NodeFS.existsSync(f.source)).toBe(false);
  expect(NodeFS.readFileSync(NodePath.join(archive, "settings.json"), "utf8")).toBe(oldSettings);
  using rollbackDb = new NodeSqlite.DatabaseSync(NodePath.join(archive, "statev2.sqlite"), {
    readOnly: true,
  });
  expect(rollbackDb.prepare("SELECT id FROM projects").get()).toEqual({ id: "old-project" });

  NodeFS.mkdirSync(f.source);
  NodeFS.writeFileSync(NodePath.join(f.source, "settings.json"), "restored separately");
  archivePreviousConveneState(f.home);
  expect(NodeFS.readFileSync(NodePath.join(f.source, "settings.json"), "utf8")).toBe(
    "restored separately",
  );
  expect(NodeFS.readFileSync(NodePath.join(archive, "settings.json"), "utf8")).toBe(oldSettings);
});

it.each([
  "unreadable source log",
  "unreadable full source log",
  "failed destination write",
  "unreadable C3 database",
  "unreadable native session database",
])("isolates only an unreadable Antigravity transcript chunk (%s)", async (failure) => {
  using f = fixture();
  const provider = NodePath.join(
    f.source,
    "providers",
    "antigravity",
    "profile",
    "antigravity-acp",
  );
  const chunk = NodePath.join(
    provider,
    "brain",
    "session",
    ".system_generated",
    "logs",
    "chunks",
    failure === "unreadable full source log" ? "transcript_full" : "transcript",
    "00000001.jsonl",
  );
  const goodChunk = NodePath.join(NodePath.dirname(chunk), "00000002.jsonl");
  const nativeSession = NodePath.join(provider, "conversations", "session.db");
  const database = NodePath.join(f.source, "statev2.sqlite");
  NodeFS.mkdirSync(NodePath.dirname(chunk), { recursive: true });
  NodeFS.mkdirSync(NodePath.dirname(nativeSession), { recursive: true });
  NodeFS.writeFileSync(chunk, "old chunk");
  NodeFS.writeFileSync(goodChunk, "readable chunk");
  NodeFS.writeFileSync(nativeSession, "native session");
  NodeFS.writeFileSync(database, "C3 session database");

  const actualFs = await vi.importActual<typeof NodeFS>("node:fs");
  const failedFile =
    failure === "unreadable C3 database"
      ? database
      : failure === "unreadable native session database"
        ? nativeSession
        : chunk;
  const ioError = Object.assign(new Error("I/O error"), { code: "EIO", path: failedFile });
  using _copy = vi.spyOn(NodeFS, "cpSync").mockImplementation((source, target, options) => {
    if (source === failedFile) {
      actualFs.writeFileSync(target, "partial output");
      throw ioError;
    }
    actualFs.cpSync(source, target, {
      ...options,
      filter: (file, destination) => {
        const include = options?.filter?.(file, destination) ?? true;
        if (include && file === failedFile) throw ioError;
        return include;
      },
    });
  });
  using _read = vi.spyOn(NodeFS, "readFileSync").mockImplementation((file, options) => {
    if (file === failedFile && failure !== "failed destination write") throw ioError;
    return actualFs.readFileSync(file, options);
  });

  if (failure !== "unreadable source log" && failure !== "unreadable full source log") {
    expect(() => migrateConveneHome(f.home, f.profiles)).toThrow(ioError);
    expect(NodeFS.existsSync(f.target)).toBe(false);
    return;
  }

  expect(migrateConveneHome(f.home, f.profiles)).toEqual({
    status: "migrated",
    unreadableLogs: [chunk],
  });
  const migrated = (file: string) => NodePath.join(f.target, NodePath.relative(f.source, file));
  expect(NodeFS.existsSync(migrated(chunk))).toBe(false);
  expect(actualFs.readFileSync(chunk, "utf8")).toBe("old chunk");
  expect(NodeFS.readFileSync(migrated(goodChunk), "utf8")).toBe("readable chunk");
  expect(NodeFS.readFileSync(migrated(nativeSession), "utf8")).toBe("native session");
  expect(NodeFS.readFileSync(migrated(database), "utf8")).toBe("C3 session database");
  expect(migrateConveneHome(f.home, f.profiles).status).toBe("nothing-to-migrate");
  archivePreviousConveneState(f.home);
  expect(NodeFS.existsSync(chunk)).toBe(true);
});

it.runIf(HostProcess.Platform.defaultValue() !== "win32")(
  "keeps Code Server data without copying a stale Unix socket",
  async () => {
    using f = fixture();
    const data = NodePath.join(f.source, "..", "tools", "code-server", "data");
    const socket = NodePath.join(data, "code-server-ipc.sock");
    const listenerPath = NodePath.join(f.home, "ipc");
    NodeFS.mkdirSync(data, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(data, "settings.json"), '{"fixture": true}');
    {
      await using listener = NodeNet.createServer();
      await new Promise<void>((resolve, reject) => {
        listener.once("error", reject);
        listener.listen(listenerPath, resolve);
      });
      NodeFS.renameSync(listenerPath, socket);
    }

    expect(migrateConveneHome(f.home, f.profiles).status).toBe("migrated");
    expect(NodeFS.lstatSync(socket).isSocket()).toBe(true);
    const migratedData = NodePath.join(f.target, "..", "tools", "code-server", "data");
    expect(NodeFS.existsSync(NodePath.join(migratedData, "code-server-ipc.sock"))).toBe(false);
    expect(NodeFS.readFileSync(NodePath.join(migratedData, "settings.json"), "utf8")).toBe(
      '{"fixture": true}',
    );
  },
);

it("waits for the old server to exit and can retry without an incomplete destination", () => {
  using f = fixture();
  {
    using oldServer = new NodeSqlite.DatabaseSync(NodePath.join(f.source, "server-owner.sqlite"));
    oldServer.exec("BEGIN EXCLUSIVE");
    expect(() => migrateConveneHome(f.home, f.profiles)).toThrow(
      "Quit T3 Code for Convene completely",
    );
    expect(NodeFS.existsSync(f.target)).toBe(false);
  }
  expect(migrateConveneHome(f.home, f.profiles).status).toBe("migrated");
  {
    using restartedServer = new NodeSqlite.DatabaseSync(
      NodePath.join(f.source, "server-owner.sqlite"),
    );
    restartedServer.exec("BEGIN EXCLUSIVE");
    expect(() => archivePreviousConveneState(f.home)).toThrow("Quit T3 Code for Convene");
    expect(NodeFS.existsSync(f.source)).toBe(true);
  }
  archivePreviousConveneState(f.home);
  expect(NodeFS.existsSync(f.source)).toBe(false);
});

it("preserves existing independent C3 data and the previous installation", () => {
  using f = fixture();
  NodeFS.mkdirSync(f.target, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(f.target, "settings.json"), "C3 settings");
  NodeFS.writeFileSync(NodePath.join(f.source, "settings.json"), "previous settings");
  expect(migrateConveneHome(f.home, f.profiles).status).toBe("destination-exists");
  expect(NodeFS.readFileSync(NodePath.join(f.target, "settings.json"), "utf8")).toBe("C3 settings");
  expect(NodeFS.readFileSync(NodePath.join(f.source, "settings.json"), "utf8")).toBe(
    "previous settings",
  );
});

it("preserves an existing C3 Electron profile and leaves the old database available", () => {
  using f = fixture();
  const oldProfile = NodePath.join(f.profiles, "t3code-convene-v2");
  const newProfile = NodePath.join(f.profiles, "c3-code");
  NodeFS.mkdirSync(oldProfile);
  NodeFS.mkdirSync(newProfile);
  NodeFS.writeFileSync(NodePath.join(oldProfile, "Local State"), "previous keys");
  NodeFS.writeFileSync(NodePath.join(newProfile, "Local State"), "C3 keys");
  expect(migrateConveneHome(f.home, f.profiles).status).toBe("destination-exists");
  expect(NodeFS.existsSync(f.target)).toBe(false);
  expect(NodeFS.readFileSync(NodePath.join(oldProfile, "Local State"), "utf8")).toBe(
    "previous keys",
  );
  expect(NodeFS.readFileSync(NodePath.join(newProfile, "Local State"), "utf8")).toBe("C3 keys");
});
