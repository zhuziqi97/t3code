// @effect-diagnostics nodeBuiltinImport:off - The one-time copy must finish before Electron opens either profile or launches the new backend.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as Schema from "effect/Schema";

import {
  CONVENE_DESKTOP_IDENTITY,
  LEGACY_CONVENE_DESKTOP_IDENTITY,
} from "@t3tools/shared/conveneDesktopIdentity";
import { fromLenientJson } from "@t3tools/shared/schemaJson";

const MIGRATION_MARKER = "convene-home-imported";
const ANTIGRAVITY_TRANSCRIPT_CHUNK =
  /^userdata\/providers\/antigravity\/[^/]+\/antigravity-acp\/brain\/[^/]+\/\.system_generated\/logs\/chunks\/transcript(?:_full)?\/\d{8}\.jsonl$/u;
const REBUILDABLE_PROFILE_DIRS = new Set([
  "Cache",
  "Code Cache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
  "GPUCache",
  "GrShaderCache",
  "SingletonCookie",
  "SingletonLock",
  "SingletonSocket",
]);
const decodeSettings = Schema.decodeSync(
  fromLenientJson(Schema.Record(Schema.String, Schema.Json)),
);

function retainExistingWorktrees(stagedHome: string, worktrees: string) {
  if (!NodeFS.existsSync(worktrees)) return;
  const settingsPath = NodePath.join(stagedHome, "userdata", "settings.json");
  const settings = NodeFS.existsSync(settingsPath)
    ? decodeSettings(NodeFS.readFileSync(settingsPath, "utf8"))
    : {};
  const previous = Array.isArray(settings.previousWorktreesDirectories)
    ? settings.previousWorktreesDirectories
    : [];
  // Checkouts already registered in Git keep their original absolute paths.
  if (previous.includes(worktrees)) return;
  NodeFS.writeFileSync(
    settingsPath,
    `${JSON.stringify({ ...settings, previousWorktreesDirectories: [...previous, worktrees] }, null, 2)}\n`,
    { mode: 0o600 },
  );
}

function copyChromiumProfile(appDataDirectory: string) {
  const source = NodePath.join(
    appDataDirectory,
    LEGACY_CONVENE_DESKTOP_IDENTITY.electronUserDataName,
  );
  const target = NodePath.join(appDataDirectory, CONVENE_DESKTOP_IDENTITY.electronUserDataName);
  if (!NodeFS.existsSync(source)) return true;
  if (NodeFS.existsSync(target)) {
    return NodeFS.existsSync(NodePath.join(target, MIGRATION_MARKER));
  }
  const staged = NodeFS.mkdtempSync(NodePath.join(appDataDirectory, ".c3-profile-"));
  try {
    NodeFS.cpSync(source, staged, {
      recursive: true,
      verbatimSymlinks: true,
      filter: (file) => !REBUILDABLE_PROFILE_DIRS.has(NodePath.relative(source, file)),
    });
    NodeFS.writeFileSync(NodePath.join(staged, MIGRATION_MARKER), "", { mode: 0o600 });
    NodeFS.renameSync(staged, target);
    return true;
  } finally {
    NodeFS.rmSync(staged, { recursive: true, force: true });
  }
}

function withPreviousStateLock<A>(ownerFile: string, use: () => A): A {
  const lock = new NodeSqlite.DatabaseSync(ownerFile, { timeout: 0 });
  try {
    try {
      lock.exec("BEGIN EXCLUSIVE");
    } catch (error) {
      if (error instanceof Error && "errcode" in error && error.errcode === 5) {
        throw new Error(
          "Quit T3 Code for Convene completely, including its tray and background server, then open C3 Code again.",
          { cause: error },
        );
      }
      throw error;
    }
    return use();
  } finally {
    lock.close();
  }
}

function isIoError(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "EIO";
}

function copyAntigravityTranscriptChunk(source: string, target: string) {
  try {
    NodeFS.cpSync(source, target);
    return true;
  } catch (copyError) {
    if (!isIoError(copyError)) throw copyError;
    // Copy can report EIO for either side. Only an unreadable source can be omitted.
    try {
      NodeFS.readFileSync(source);
    } catch (readError) {
      if (!isIoError(readError)) throw copyError;
      NodeFS.rmSync(target, { force: true });
      return false;
    }
    throw copyError;
  }
}

export function migrateConveneHome(homeDirectory: string, appDataDirectory: string) {
  const source = NodePath.join(homeDirectory, LEGACY_CONVENE_DESKTOP_IDENTITY.homeDirectoryName);
  const target = NodePath.join(homeDirectory, CONVENE_DESKTOP_IDENTITY.homeDirectoryName);
  const sourceState = NodePath.join(source, "userdata");
  if (
    !NodeFS.existsSync(sourceState) ||
    NodeFS.existsSync(NodePath.join(target, MIGRATION_MARKER))
  ) {
    return { status: "nothing-to-migrate" } as const;
  }
  if (NodeFS.existsSync(target)) return { status: "destination-exists" } as const;

  const ownerFile = NodePath.join(sourceState, "server-owner.sqlite");
  return withPreviousStateLock(ownerFile, () => {
    if (NodeFS.existsSync(target)) return { status: "destination-exists" } as const;
    const staged = NodeFS.mkdtempSync(NodePath.join(homeDirectory, ".c3-home-"));
    const unreadableLogs: string[] = [];
    try {
      NodeFS.cpSync(source, staged, {
        recursive: true,
        verbatimSymlinks: true,
        filter: (file, stagedFile) => {
          const entry = NodePath.relative(source, file);
          if (
            entry === "worktrees" ||
            entry === "dev" ||
            entry === "bin" ||
            entry === "runtime" ||
            file.startsWith(ownerFile) ||
            file === NodePath.join(sourceState, "server-runtime.json")
          )
            return false;
          const stats = NodeFS.lstatSync(file);
          if (
            stats.isFile() &&
            ANTIGRAVITY_TRANSCRIPT_CHUNK.test(entry.split(NodePath.sep).join("/"))
          ) {
            if (!copyAntigravityTranscriptChunk(file, stagedFile)) unreadableLogs.push(file);
            return false;
          }
          return !stats.isSocket();
        },
      });
      retainExistingWorktrees(staged, NodePath.join(source, "worktrees"));
      if (!copyChromiumProfile(appDataDirectory)) return { status: "destination-exists" } as const;
      NodeFS.writeFileSync(NodePath.join(staged, MIGRATION_MARKER), unreadableLogs.join("\n"), {
        mode: 0o600,
      });
      NodeFS.renameSync(staged, target);
    } finally {
      NodeFS.rmSync(staged, { recursive: true, force: true });
    }
    return { status: "migrated", unreadableLogs } as const;
  });
}

export function archivePreviousConveneState(homeDirectory: string) {
  const source = NodePath.join(
    homeDirectory,
    LEGACY_CONVENE_DESKTOP_IDENTITY.homeDirectoryName,
    "userdata",
  );
  const targetMarker = NodePath.join(
    homeDirectory,
    CONVENE_DESKTOP_IDENTITY.homeDirectoryName,
    MIGRATION_MARKER,
  );
  const archive = NodePath.join(homeDirectory, ".convene-code-rollback");
  const stateBackup = NodePath.join(archive, "userdata");
  if (
    !NodeFS.existsSync(targetMarker) ||
    !NodeFS.existsSync(source) ||
    NodeFS.existsSync(stateBackup) ||
    NodeFS.statSync(targetMarker).size > 0
  ) {
    return;
  }

  withPreviousStateLock(NodePath.join(source, "server-owner.sqlite"), () => {
    NodeFS.mkdirSync(archive, { recursive: true, mode: 0o700 });
    NodeFS.renameSync(source, stateBackup);
  });
}
