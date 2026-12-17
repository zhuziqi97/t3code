// oxlint-disable effecttsgo/node-builtin-import -- the copy must finish before Electron opens either profile or launches the backend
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
const DISPOSABLE = new Set([
  "worktrees",
  "dev",
  "bin",
  "runtime",
  "caches/native-app-icons",
  "caches/pull-requests",
  "caches/npm",
  "caches/worktree-checkouts",
  "caches/pi-status-probe",
  "userdata/server-runtime.json",
  "userdata/antigravity-tmp",
  "userdata/opencode-servers",
  "userdata/logs/provider",
]);
const REBUILDABLE_PROFILE_DIRS = new Set([
  "Cache",
  "Code Cache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
  "GPUCache",
  "ShaderCache",
  "GPUPersistentCache",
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

function promoteWithProfile(appDataDirectory: string, promoteHome: () => void) {
  const source = NodePath.join(
    appDataDirectory,
    LEGACY_CONVENE_DESKTOP_IDENTITY.electronUserDataName,
  );
  const target = NodePath.join(appDataDirectory, CONVENE_DESKTOP_IDENTITY.electronUserDataName);
  if (!NodeFS.statSync(source, { throwIfNoEntry: false })) {
    promoteHome();
    return true;
  }
  if (NodeFS.existsSync(target)) return false;
  const staged = NodeFS.mkdtempSync(NodePath.join(appDataDirectory, ".c3-profile-"));
  try {
    NodeFS.cpSync(source, staged, {
      recursive: true,
      verbatimSymlinks: true,
      filter: (file) => !REBUILDABLE_PROFILE_DIRS.has(NodePath.relative(source, file)),
    });
    NodeFS.writeFileSync(NodePath.join(staged, MIGRATION_MARKER), "", { mode: 0o600 });
    NodeFS.renameSync(staged, target);
    try {
      promoteHome();
    } catch (error) {
      // Only undo the profile we just installed, never an independent C3 profile.
      NodeFS.renameSync(target, staged);
      throw error;
    }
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

// A failed copy can be a write error. Confirm source damage without buffering a whole attachment.
function copyRecoverableFile(source: string, target: string) {
  try {
    NodeFS.cpSync(source, target);
    return true;
  } catch (copyError) {
    if (!isIoError(copyError)) throw copyError;
    try {
      const fd = NodeFS.openSync(source, "r");
      try {
        const buffer = Buffer.allocUnsafe(64 * 1024);
        while (NodeFS.readSync(fd, buffer) > 0) {
          // Stop at EOF or the first unreadable block.
        }
      } finally {
        NodeFS.closeSync(fd);
      }
    } catch (readError) {
      if (!isIoError(readError)) throw copyError;
      NodeFS.rmSync(target, { force: true });
      return false;
    }
    throw copyError;
  }
}

function copyHome(source: string, staged: string) {
  const missingFiles: string[] = [];
  const isolated = new Map<string, string>();
  NodeFS.cpSync(source, staged, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (file, stagedFile) => {
      const entry = NodePath.relative(source, file).split(NodePath.sep).join("/");
      if (
        DISPOSABLE.has(entry) ||
        /^userdata\/server-owner\.sqlite(?:-(?:shm|wal|journal))?$/u.test(entry) ||
        /^userdata\/usage-[^/]+-cache-v\d+\.json$/u.test(entry) ||
        /^userdata\/logs\/(?:(?:(?:server|desktop)\.trace|renderer-history|event-loop-stalls)\.ndjson|server-child\.log)(?:\.\d+)?$/u.test(
          entry,
        )
      )
        return false;
      const instance = /^userdata\/providers\/[^/]+\/[^/]+\//u.exec(entry)?.[0];
      if (instance && isolated.has(instance)) return false;
      const stats = NodeFS.lstatSync(file);
      if (stats.isSocket()) return false;
      if (!stats.isFile()) return true;
      const asset = /^userdata\/(?:attachments|browser-artifacts|logs\/terminals)\//u.test(entry);
      if (!asset && !instance) return true;
      if (
        /^userdata\/providers\/codex\/[^/]+\/shadow\/models_cache(?:\.[^/]+)?\.json$/u.test(entry)
      )
        return false;
      if (!copyRecoverableFile(file, stagedFile)) {
        // Isolate native state as a unit. A transcript is supplementary history.
        if (
          instance &&
          !/(?:^|\/)logs?\/.*\.(?:jsonl|ndjson|log)(?:\.\d+)?$/u.test(entry.slice(instance.length))
        ) {
          isolated.set(instance, file);
        } else {
          missingFiles.push(file);
        }
      }
      return false;
    },
  });
  for (const instance of isolated.keys()) {
    NodeFS.rmSync(NodePath.join(staged, instance), { recursive: true, force: true });
  }
  return { missingFiles, isolatedProviders: Array.from(isolated.values()) };
}

function previousStateChanged(state: string, imported?: number) {
  return [
    "statev2.sqlite",
    "statev2.sqlite-wal",
    "state.sqlite",
    "state.sqlite-wal",
    "settings.json",
    "desktop-settings.json",
    "client-settings.json",
    "saved-environments.json",
    "keybindings.json",
  ].some((name) => {
    const file = NodeFS.statSync(NodePath.join(state, name), { throwIfNoEntry: false });
    return file?.isFile() && (imported === undefined || file.mtimeMs > imported);
  });
}

export function migrateConveneHome(homeDirectory: string, appDataDirectory: string) {
  const source = NodePath.join(homeDirectory, LEGACY_CONVENE_DESKTOP_IDENTITY.homeDirectoryName);
  const target = NodePath.join(homeDirectory, CONVENE_DESKTOP_IDENTITY.homeDirectoryName);
  const sourceState = NodePath.join(source, "userdata");
  const marker = NodePath.join(target, MIGRATION_MARKER);
  if (!NodeFS.statSync(sourceState, { throwIfNoEntry: false }))
    return { status: "nothing-to-migrate" } as const;
  if (NodeFS.existsSync(marker)) {
    const wasArchived = NodeFS.existsSync(NodePath.join(homeDirectory, ".convene-code-rollback"));
    // Restoring archived files can preserve timestamps older than the import.
    if (
      previousStateChanged(sourceState, wasArchived ? undefined : NodeFS.statSync(marker).mtimeMs)
    ) {
      return { status: "previous-data-changed" } as const;
    }
    return { status: "nothing-to-migrate" } as const;
  }
  if (NodeFS.existsSync(target)) return { status: "destination-exists" } as const;

  const ownerFile = NodePath.join(sourceState, "server-owner.sqlite");
  return withPreviousStateLock(ownerFile, () => {
    if (NodeFS.existsSync(target)) return { status: "destination-exists" } as const;
    const staged = NodeFS.mkdtempSync(NodePath.join(homeDirectory, ".c3-home-"));
    try {
      const result = copyHome(source, staged);
      retainExistingWorktrees(staged, NodePath.join(source, "worktrees"));
      const report = [
        ...result.missingFiles.map((file) => "Missing file: " + file),
        ...result.isolatedProviders.map((file) => "Provider profile not imported due to: " + file),
      ].join("\n");
      NodeFS.writeFileSync(NodePath.join(staged, MIGRATION_MARKER), report, { mode: 0o600 });
      if (!promoteWithProfile(appDataDirectory, () => NodeFS.renameSync(staged, target))) {
        return { status: "destination-exists" } as const;
      }
      return { status: "migrated", ...result, marker } as const;
    } finally {
      NodeFS.rmSync(staged, { recursive: true, force: true });
    }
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
    NodeFS.existsSync(archive) ||
    NodeFS.statSync(targetMarker).size > 0
  ) {
    return;
  }

  withPreviousStateLock(NodePath.join(source, "server-owner.sqlite"), () => {
    if (previousStateChanged(source, NodeFS.statSync(targetMarker).mtimeMs)) return;
    NodeFS.mkdirSync(archive, { recursive: true, mode: 0o700 });
    NodeFS.renameSync(source, stateBackup);
  });
}
