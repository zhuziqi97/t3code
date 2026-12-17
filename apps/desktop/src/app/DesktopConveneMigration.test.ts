// oxlint-disable effecttsgo/node-builtin-import -- real files and SQLite locks exercise the synchronous Electron migration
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
  if (HostProcess.Platform.defaultValue() === "win32") return;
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
  "codex credential",
  "legacy transcript",
  "provider log",
  "attachment",
  "terminal history",
  "target full",
  "locked credential",
] as const)("separates source damage from unsafe migration failures (%s)", async (failure) => {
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
  const other = NodePath.join(f.source, "providers", "codex", "second", "shadow", "auth.json");
  NodeFS.mkdirSync(NodePath.dirname(other), { recursive: true });
  NodeFS.writeFileSync(other, "independent");
  const failedFile = {
    "unreadable C3 database": database,
    "unreadable native session database": nativeSession,
    "codex credential": NodePath.join(
      f.source,
      "providers",
      "codex",
      "first",
      "shadow",
      "auth.json",
    ),
    "locked credential": NodePath.join(
      f.source,
      "providers",
      "codex",
      "first",
      "shadow",
      "auth.json",
    ),
    "provider log": NodePath.join(
      f.source,
      "providers",
      "codex",
      "second",
      "shadow",
      "log",
      "codex.log",
    ),
    "legacy transcript": NodePath.join(chunk, "../../..", "transcript.jsonl"),
    attachment: NodePath.join(f.source, "attachments", "doc"),
    "terminal history": NodePath.join(f.source, "logs", "terminals", "history.log"),
    "unreadable source log": chunk,
    "unreadable full source log": chunk,
    "failed destination write": chunk,
    "target full": chunk,
  }[failure]!;
  NodeFS.mkdirSync(NodePath.dirname(failedFile), { recursive: true });
  NodeFS.writeFileSync(failedFile, "preserve");
  const ioError = Object.assign(new Error("I/O error"), {
    code: failure === "target full" ? "ENOSPC" : failure === "locked credential" ? "EACCES" : "EIO",
    path: failedFile,
  });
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
  using _read = vi
    .spyOn(NodeFS, "readSync")
    .mockImplementation((...args: Parameters<typeof NodeFS.readSync>) => {
      if (failure !== "failed destination write") throw ioError;
      return actualFs.readSync(...args);
    });
  if (
    [
      "failed destination write",
      "unreadable C3 database",
      "target full",
      "locked credential",
    ].includes(failure)
  ) {
    expect(() => migrateConveneHome(f.home, f.profiles)).toThrow(ioError);
    expect(NodeFS.existsSync(f.target)).toBe(false);
    return;
  }
  const result = migrateConveneHome(f.home, f.profiles);
  expect(result.status).toBe("migrated");
  const migrated = (file: string) => NodePath.join(f.target, NodePath.relative(f.source, file));
  expect(NodeFS.existsSync(migrated(failedFile))).toBe(false);
  expect(actualFs.readFileSync(failedFile, "utf8")).toBe("preserve");
  expect(actualFs.readFileSync(migrated(other), "utf8")).toBe("independent");
  if (failure === "unreadable native session database") {
    expect(NodeFS.existsSync(migrated(provider))).toBe(false);
  } else {
    expect(actualFs.readFileSync(migrated(goodChunk), "utf8")).toBe("readable chunk");
    expect(actualFs.readFileSync(migrated(nativeSession), "utf8")).toBe("native session");
  }
  expect(actualFs.readFileSync(migrated(database), "utf8")).toBe("C3 session database");
  const report = actualFs.readFileSync(
    NodePath.join(f.home, ".c3-code", "convene-home-imported"),
    "utf8",
  );
  expect(report).toContain(failedFile);
  expect(migrateConveneHome(f.home, f.profiles).status).toBe("nothing-to-migrate");
  archivePreviousConveneState(f.home);
  expect(NodeFS.existsSync(failedFile)).toBe(true);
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
  if (HostProcess.Platform.defaultValue() === "win32") return;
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

it("leaves disposable files behind and keeps terminal history and unknown user files", () => {
  using f = fixture();
  const disposable = [
    "caches/native-app-icons/a.png",
    "userdata/logs/server.trace.ndjson",
    "userdata/logs/desktop.trace.ndjson.1",
    "userdata/logs/server-child.log",
    "userdata/logs/provider/events.log",
    "userdata/usage-opencode-cache-v1.json",
    "userdata/usage-cursor-account-cache-v2.json",
    "userdata/antigravity-tmp/run/pid",
    "userdata/opencode-servers/pid.json",
  ];
  const keep = [
    "userdata/logs/terminals/history.log",
    "userdata/attachments/logs/test.jsonl",
    "userdata/secrets/key",
    "tools/code-server/data/settings.json",
  ];
  for (const entry of [...disposable, ...keep]) {
    const path = NodePath.join(f.home, ".convene-code", entry);
    NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
    NodeFS.writeFileSync(path, "original");
  }
  const shader = NodePath.join(f.profiles, "t3code-convene-v2", "ShaderCache");
  NodeFS.mkdirSync(shader, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(shader, "data"), "cache");
  expect(migrateConveneHome(f.home, f.profiles).status).toBe("migrated");
  for (const entry of disposable)
    expect(NodeFS.existsSync(NodePath.join(f.home, ".c3-code", entry)), entry).toBe(false);
  for (const entry of keep)
    expect(NodeFS.readFileSync(NodePath.join(f.home, ".c3-code", entry), "utf8")).toBe("original");
  expect(NodeFS.existsSync(NodePath.join(f.profiles, "c3-code", "ShaderCache"))).toBe(false);
});

it("reimports current browser state after home promotion fails", async () => {
  using f = fixture();
  const old = NodePath.join(f.profiles, "t3code-convene-v2");
  NodeFS.mkdirSync(old);
  NodeFS.writeFileSync(NodePath.join(old, "Local State"), "v1");
  const actual = await vi.importActual<typeof NodeFS>("node:fs");
  {
    using _rename = vi.spyOn(NodeFS, "renameSync").mockImplementation((a, b) => {
      if (b === NodePath.join(f.home, ".c3-code")) throw new Error("promotion failed");
      actual.renameSync(a, b);
    });
    expect(() => migrateConveneHome(f.home, f.profiles)).toThrow("promotion failed");
  }
  NodeFS.writeFileSync(NodePath.join(old, "Local State"), "v2");
  expect(migrateConveneHome(f.home, f.profiles).status).toBe("migrated");
  expect(NodeFS.readFileSync(NodePath.join(f.profiles, "c3-code", "Local State"), "utf8")).toBe(
    "v2",
  );
});

it.runIf(HostProcess.Platform.defaultValue() !== "win32")(
  "never archives a restored installation on a subsequent launch",
  () => {
    using f = fixture();
    const settings = NodePath.join(f.source, "settings.json");
    NodeFS.writeFileSync(settings, "{}");
    NodeFS.utimesSync(settings, 1, 1);
    expect(migrateConveneHome(f.home, f.profiles).status).toBe("migrated");
    archivePreviousConveneState(f.home);

    NodeFS.mkdirSync(f.source);
    expect(migrateConveneHome(f.home, f.profiles).status).toBe("nothing-to-migrate");
    const runtime = NodePath.join(f.source, "device", "agent-device");
    NodeFS.mkdirSync(runtime, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(runtime, "socket-path"), "runtime only");
    expect(migrateConveneHome(f.home, f.profiles).status).toBe("nothing-to-migrate");
    expect(migrateConveneHome(f.home, f.profiles).status).toBe("nothing-to-migrate");
    NodeFS.rmSync(f.source, { recursive: true });

    NodeFS.renameSync(NodePath.join(f.home, ".convene-code-rollback", "userdata"), f.source);
    expect(migrateConveneHome(f.home, f.profiles).status).toBe("previous-data-changed");
    archivePreviousConveneState(f.home);
    expect(NodeFS.readFileSync(settings, "utf8")).toBe("{}");
    expect(NodeFS.readFileSync(NodePath.join(f.target, "settings.json"), "utf8")).toBe("{}");
  },
);

it("recognizes writes to the retained old database without overwriting either copy", () => {
  using f = fixture();
  const db = NodePath.join(f.source, "statev2.sqlite");
  NodeFS.writeFileSync(db, "before");
  expect(migrateConveneHome(f.home, f.profiles).status).toBe("migrated");
  NodeFS.writeFileSync(db, "after");
  NodeFS.utimesSync(NodePath.join(f.home, ".c3-code", "convene-home-imported"), 1, 1);
  expect(migrateConveneHome(f.home, f.profiles).status).toBe("previous-data-changed");
  expect(NodeFS.readFileSync(NodePath.join(f.target, "statev2.sqlite"), "utf8")).toBe("before");
  expect(NodeFS.readFileSync(db, "utf8")).toBe("after");
});
