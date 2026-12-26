import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { EventId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../project/ProjectFaviconResolver.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as T3ProjectFileLoader from "../project/T3ProjectFileLoader.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as LayoutCommandApprovals from "../workspace/LayoutCommandApprovals.ts";
import * as WorktreeRestore from "../workspace/restoreMissingWorktree.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import * as TaskFolderStore from "../workspace/TaskFolderStore.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import { withTurnStartLease } from "../workspace/workspaceLease.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { layerRealGit } from "../../testkit/ProviderTurnStartFixtures.ts";
import * as RuntimeLayer from "./runtimeLayer.ts";

const layerProjectMetadata = ProjectEnrichmentService.layer.pipe(
  Layer.provide(RepositoryIdentityResolver.layer),
  Layer.provide(ProjectFaviconResolver.layer.pipe(Layer.provide(T3ProjectFileLoader.layer))),
  Layer.provideMerge(WorkspacePaths.layer),
);
const layerRestore = WorktreeRestore.layerThreadWorktreeRestore.pipe(
  Layer.provideMerge(RuntimeLayer.layerProjectService.pipe(Layer.provide(layerProjectMetadata))),
  Layer.provideMerge(
    TaskFolders.layer.pipe(
      Layer.provide(
        Layer.mergeAll(TaskFolderStore.layer, ProjectionStore.layer, LayoutCommandApprovals.layer),
      ),
      Layer.provide(ManagedPolicy.layerTest()),
    ),
  ),
);

const layerTest = layerRestore.pipe(
  Layer.provideMerge(TaskFolderStore.layer),
  Layer.provideMerge(ProjectStore.layer),
  Layer.provideMerge(layerRealGit),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(NodeServices.layer),
);

const registerProject = Effect.fn("WorktreeRecovery.registerProject")(function* (
  workspaceRoot: string,
) {
  const projectId = ProjectId.make(workspaceRoot);
  const projects = yield* ProjectStore.ProjectStoreV2;
  const at = "2026-03-24T00:00:00.000Z";
  yield* projects.apply({
    aggregateKind: "project",
    aggregateId: projectId,
    sequence: 1,
    occurredAt: at,
    eventId: EventId.make(`project:${projectId}`),
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    type: "project.created",
    payload: {
      projectId,
      title: "Workspace",
      workspaceRoot,
      defaultModelSelection: null,
      scripts: [],
      createdAt: at,
      updatedAt: at,
    },
  });
  return projectId;
});

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { baseDir, worktreesDir } = yield* ServerConfig.ServerConfig;
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const workspaceRoot = path.join(baseDir, "project");
  const worktreePath = path.join(worktreesDir, "project", "restore");
  const git = (cwd: string, args: ReadonlyArray<string>) =>
    driver
      .execute({ operation: "test.worktreeRecovery", cwd, args })
      .pipe(Effect.map((result) => result.stdout.trim()));
  yield* fs.makeDirectory(workspaceRoot);
  yield* git(workspaceRoot, ["init", "-b", "main"]);
  yield* git(workspaceRoot, ["config", "user.name", "Test"]);
  yield* git(workspaceRoot, ["config", "user.email", "test@example.com"]);
  yield* git(workspaceRoot, ["commit", "--allow-empty", "-m", "base"]);
  yield* git(workspaceRoot, ["branch", "feature/restore"]);
  const projectId = yield* registerProject(workspaceRoot);
  const restore = yield* WorktreeRestore.ThreadWorktreeRestore;
  const thread = {
    id: ThreadId.make("restore"),
    projectId,
    worktreePath,
    branch: "feature/restore",
  };
  return { fs, path, baseDir, worktreesDir, workspaceRoot, worktreePath, git, restore, thread };
});

it.effect("recreates a managed checkout from the original local branch", () =>
  Effect.gen(function* () {
    const { fs, path, workspaceRoot, worktreePath, git, restore, thread } = yield* fixture;
    yield* git(workspaceRoot, ["worktree", "add", worktreePath, thread.branch]);
    yield* fs.writeFileString(path.join(worktreePath, "thread.txt"), "thread work");
    yield* git(worktreePath, ["add", "."]);
    yield* git(worktreePath, ["commit", "-m", "thread tip"]);
    const threadTip = yield* git(worktreePath, ["rev-parse", "HEAD"]);
    yield* git(workspaceRoot, ["tag", thread.branch, "HEAD"]);

    for (const leftover of [false, true]) {
      yield* fs.remove(worktreePath, { recursive: true });
      if (leftover) {
        yield* fs.makeDirectory(path.join(worktreePath, "node_modules"), { recursive: true });
      }
      yield* restore.restore(thread);
      assert.equal(yield* git(worktreePath, ["branch", "--show-current"]), thread.branch);
      assert.equal(yield* git(worktreePath, ["rev-parse", "HEAD"]), threadTip);
      assert.equal(yield* fs.readFileString(path.join(worktreePath, "thread.txt")), "thread work");
    }
  }).pipe(Effect.provide(layerTest)),
);

it.effect("leaves a deleted local branch missing even when it was pushed", () =>
  Effect.gen(function* () {
    const { baseDir, fs, path, workspaceRoot, worktreePath, git, restore, thread } = yield* fixture;
    const remote = path.join(baseDir, "origin.git");
    yield* git(baseDir, ["init", "--bare", "-b", "main", remote]);
    yield* git(workspaceRoot, ["remote", "add", "origin", remote]);
    yield* git(workspaceRoot, ["push", "origin", thread.branch]);
    yield* git(workspaceRoot, ["branch", "-D", thread.branch]);
    const error = yield* Effect.flip(restore.restore(thread));
    assert.equal(error._tag, "WorktreeRecreateMissingBranchError");
    assert.isFalse(yield* fs.exists(worktreePath));
  }).pipe(Effect.provide(layerTest)),
);

it.effect("leaves a managed non-Git directory with user files intact", () =>
  Effect.gen(function* () {
    const { fs, path, worktreePath, restore, thread } = yield* fixture;
    const findRemovedWorktree = yield* WorktreeRestore.makeFindRemovedWorktree();
    yield* fs.makeDirectory(path.join(worktreePath, "node_modules"), { recursive: true });
    assert.deepStrictEqual(yield* findRemovedWorktree(thread), Option.some(worktreePath));
    const notes = path.join(worktreePath, "notes.md");
    yield* fs.writeFileString(notes, "keep me");
    assert.isTrue(Option.isNone(yield* findRemovedWorktree(thread)));
    yield* restore.restore(thread);
    assert.equal(yield* fs.readFileString(notes), "keep me");
    assert.isFalse(yield* fs.exists(path.join(worktreePath, ".git")));
    assert.isUndefined(yield* restore.pendingSetup(thread));
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "only recreates missing worktrees one repository and branch deep inside the managed root",
  () =>
    Effect.gen(function* () {
      const { fs, path, baseDir, worktreesDir, workspaceRoot, restore, thread } = yield* fixture;
      const outside = path.join(baseDir, "outside");
      yield* fs.makeDirectory(outside);
      yield* fs.makeDirectory(worktreesDir, { recursive: true });
      yield* fs.symlink(outside, path.join(worktreesDir, "escape"));
      for (const worktreePath of [
        path.join(workspaceRoot, ".git", "missing"),
        path.join(worktreesDir, "escape", "missing"),
        path.join(outside, "missing"),
        path.join(worktreesDir, "project", "restore", "nested"),
        path.join("project", "restore"),
        `${worktreesDir}/project/../../unmanaged`,
      ]) {
        yield* restore.restore({ ...thread, worktreePath });
        assert.isFalse(yield* fs.exists(worktreePath), worktreePath);
      }
      const realManaged = path.join(baseDir, "real-worktrees");
      yield* fs.remove(path.join(worktreesDir, "escape"));
      yield* fs.remove(worktreesDir);
      yield* fs.makeDirectory(realManaged);
      yield* fs.symlink(realManaged, worktreesDir);
      const worktreePath = path.join(realManaged, "project", "restore");
      yield* restore.restore({ ...thread, worktreePath });
      assert.isTrue(yield* fs.exists(path.join(worktreePath, ".git")));
    }).pipe(Effect.provide(layerTest)),
);

it.effect("recreates missing Scratch folders only in the Scratch root", () =>
  Effect.gen(function* () {
    const { fs, path, baseDir, workspaceRoot, restore, thread } = yield* fixture;
    const scratch = path.join(baseDir, "scratch");
    yield* fs.makeDirectory(scratch);
    const projectId = yield* registerProject(scratch);
    const worktreePath = path.join(scratch, "notes");
    yield* restore.restore({ ...thread, projectId, worktreePath, branch: null });
    assert.deepEqual(yield* fs.readDirectory(worktreePath), []);
    // Initialize Git in the Scratch root gives its threads a branch.
    const findRemovedWorktree = yield* WorktreeRestore.makeFindRemovedWorktree();
    assert.isTrue(Option.isNone(yield* findRemovedWorktree({ worktreePath, branch: "main" })));
    const outside = path.join(workspaceRoot, "notes");
    yield* restore.restore({ ...thread, worktreePath: outside, branch: null });
    assert.isFalse(yield* fs.exists(outside));
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "serializes recreation under the workspace lease and leaves setup pending across rebuilds",
  () =>
    Effect.gen(function* () {
      const { fs, path, worktreePath, restore, thread } = yield* fixture;
      const entered = yield* Deferred.make<void>();
      const started = yield* withTurnStartLease(
        worktreePath,
        Effect.gen(function* () {
          const starting = yield* restore
            .restore(thread)
            .pipe(
              Effect.ensuring(Deferred.succeed(entered, undefined)),
              Effect.forkChild({ startImmediately: true }),
            );
          assert.isFalse(yield* Deferred.isDone(entered));
          assert.isFalse(yield* fs.exists(worktreePath));
          return starting;
        }),
      );
      yield* Fiber.join(started);
      assert.isTrue(yield* fs.exists(path.join(worktreePath, ".git")));
      yield* Effect.gen(function* () {
        const restarted = yield* WorktreeRestore.ThreadWorktreeRestore;
        assert.equal((yield* restarted.pendingSetup(thread))?.worktreePath, worktreePath);
        yield* restarted.setupDone(worktreePath);
        assert.isUndefined(yield* restore.pendingSetup(thread));
      }).pipe(Effect.provide(Layer.fresh(layerRestore)));
    }).pipe(Effect.provide(layerTest)),
);

it.live("gives the next turn a whole checkout after a worktree removal is stopped", () =>
  Effect.gen(function* () {
    const { fs, path, workspaceRoot, worktreePath, git, restore, thread } = yield* fixture;
    // Enough files that the removal is still moving them when it is stopped.
    yield* Effect.forEach(
      Array.from({ length: 200 }, (_, index) => path.join(workspaceRoot, "src", `${index}`)),
      (directory) =>
        fs.makeDirectory(directory, { recursive: true }).pipe(
          Effect.andThen(
            Effect.forEach(
              Array.from({ length: 50 }, (_, index) => path.join(directory, `${index}.txt`)),
              (file) => fs.writeFileString(file, "tracked\n"),
              { discard: true },
            ),
          ),
        ),
      { concurrency: 8, discard: true },
    );
    yield* git(workspaceRoot, ["add", "."]);
    yield* git(workspaceRoot, ["commit", "-m", "files"]);
    yield* git(workspaceRoot, ["branch", "-f", thread.branch, "HEAD"]);
    yield* git(workspaceRoot, ["worktree", "add", worktreePath, thread.branch]);

    const driver = yield* GitVcsDriver.GitVcsDriver;
    const watching = yield* Deferred.make<void>();
    const moving = yield* fs
      .watch(path.join(worktreePath, "src"), {
        onReady: () => Deferred.doneUnsafe(watching, Effect.void),
      })
      .pipe(Stream.runHead, Effect.forkScoped);
    yield* Deferred.await(watching);
    const removal = yield* driver
      .removeWorktree({ cwd: workspaceRoot, path: worktreePath, force: true })
      .pipe(Effect.forkScoped);
    yield* Fiber.join(moving);
    // Closing the client or quitting the server interrupts the removal like this.
    yield* Fiber.interrupt(removal);

    yield* restore.restore(thread);
    const missing = yield* git(worktreePath, ["ls-files", "--deleted"]);
    assert.equal(missing.split("\n").filter(Boolean).length, 0);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("keeps files written since a worktree removal was stopped", () =>
  Effect.gen(function* () {
    const { fs, path, workspaceRoot, worktreePath, git, restore, thread } = yield* fixture;
    yield* git(workspaceRoot, ["worktree", "add", worktreePath, thread.branch]);
    const aside = `${worktreePath}.removing-abc123`;
    yield* fs.makeDirectory(path.join(worktreePath, "src"));
    yield* fs.makeDirectory(path.join(aside, "src"), { recursive: true });
    yield* fs.writeFileString(path.join(worktreePath, "src", "both.txt"), "new\n");
    yield* fs.writeFileString(path.join(aside, "src", "both.txt"), "old\n");
    yield* fs.writeFileString(path.join(aside, "src", "moved.txt"), "moved\n");
    yield* fs.writeFileString(path.join(aside, ".env"), "SECRET=1\n");
    const adminDir = yield* git(worktreePath, ["rev-parse", "--absolute-git-dir"]);
    yield* fs.writeFileString(path.join(adminDir, "t3-removing"), aside);

    yield* restore.restore(thread);
    const read = (...file: string[]) => fs.readFileString(path.join(...file));
    assert.equal(yield* read(worktreePath, "src", "both.txt"), "new\n");
    assert.equal(yield* read(worktreePath, "src", "moved.txt"), "moved\n");
    assert.equal(yield* read(worktreePath, ".env"), "SECRET=1\n");
    assert.equal(yield* read(aside, "src", "both.txt"), "old\n");
    assert.isFalse(yield* fs.exists(path.join(adminDir, "t3-removing")));
  }).pipe(Effect.provide(layerTest)),
);

it.effect("leaves setup pending when a task folder's own folder is recreated", () =>
  Effect.gen(function* () {
    const { fs, path, workspaceRoot, worktreePath, restore, thread } = yield* fixture;
    const store = yield* TaskFolderStore.TaskFolderStore;
    yield* store.put({
      root: worktreePath,
      projectId: thread.projectId,
      projectRoot: workspaceRoot,
      anchor: workspaceRoot,
      projectPath: worktreePath,
      projectIsWorktree: true,
      repositories: [],
    });
    yield* restore.restore(thread);
    assert.isTrue(yield* fs.exists(path.join(worktreePath, ".git")));
    assert.equal((yield* restore.pendingSetup(thread))?.worktreePath, worktreePath);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("leaves setup alone when only a plain task folder's repository is recreated", () =>
  Effect.gen(function* () {
    const { fs, path, baseDir, workspaceRoot, worktreePath, restore, thread } = yield* fixture;
    const store = yield* TaskFolderStore.TaskFolderStore;
    const api = path.join(worktreePath, "api");
    yield* fs.makeDirectory(worktreePath, { recursive: true });
    yield* store.put({
      root: worktreePath,
      projectId: thread.projectId,
      projectRoot: baseDir,
      anchor: baseDir,
      projectPath: worktreePath,
      projectIsWorktree: false,
      repositories: [{ repositoryPath: workspaceRoot, worktreePath: api, name: "api" }],
    });
    yield* restore.restore(thread);
    assert.isTrue(yield* fs.exists(path.join(api, ".git")));
    assert.isUndefined(yield* restore.pendingSetup(thread));
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each([
  "restart",
  "restart without submodule marker",
  "setup marker write failure",
  "cancel during setup marker write",
] as const)(
  "runs setup once in the retained checkout after a failed post-checkout hook (%s)",
  (scenario) =>
    Effect.gen(function* () {
      const { fs, path, git, workspaceRoot, worktreePath, restore, thread } = yield* fixture;
      const hooks = path.join(workspaceRoot, ".git", "hooks");
      const hook = path.join(hooks, "post-checkout");
      yield* fs.makeDirectory(hooks, { recursive: true });
      yield* fs.writeFileString(hook, "#!/bin/sh\nexit 1\n");
      yield* fs.chmod(hook, 0o755);
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const setupDir = path.join(stateDir, "pending-worktree-setup");
      if (scenario === "setup marker write failure") {
        yield* fs.makeDirectory(stateDir, { recursive: true });
        yield* fs.writeFileString(setupDir, "block marker creation");
      }
      if (scenario === "cancel during setup marker write") {
        const writing = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const recreate = yield* WorktreeRestore.makeRestoreMissingWorktree((checkout) =>
          Deferred.succeed(writing, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.andThen(restore.markSetupPending(checkout)),
          ),
        );
        const restoring = yield* recreate(thread).pipe(Effect.forkChild());
        yield* Deferred.await(writing);
        const cancelling = yield* Fiber.interrupt(restoring).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(cancelling);
        const stopped = yield* Fiber.await(restoring);
        assert.isTrue(stopped._tag === "Failure" && Cause.hasInterrupts(stopped.cause));
      } else {
        const failed = yield* Effect.flip(restore.restore(thread));
        assert.equal(failed._tag, "WorktreeRecreateError");
      }
      assert.equal(yield* git(worktreePath, ["branch", "--show-current"]), thread.branch);
      if (scenario !== "restart") {
        // Simulate a failed Git admin directory write without relying on Unix permissions.
        const admin = yield* git(worktreePath, ["rev-parse", "--absolute-git-dir"]);
        yield* fs.remove(path.join(admin, "t3-submodules-pending"));
      }

      const notes = path.join(worktreePath, "notes.md");
      yield* fs.writeFileString(notes, "kept in the original checkout");
      const retry = Effect.gen(function* () {
        const service = yield* WorktreeRestore.ThreadWorktreeRestore;
        yield* service.restore(thread);
        assert.equal(yield* fs.readFileString(notes), "kept in the original checkout");
        assert.equal((yield* service.pendingSetup(thread))?.worktreePath, worktreePath);
        const setupFile = path.join(worktreePath, "setup-ready");
        const setup = fs.writeFileString(setupFile, "ready");
        yield* service.runSetupOnce(
          worktreePath,
          setup.pipe(Effect.andThen(service.setupDone(worktreePath))),
          { recreated: false },
        );
        assert.equal(yield* fs.readFileString(setupFile), "ready");
        yield* service.restore(thread);
        assert.isUndefined(yield* service.pendingSetup(thread));
      });
      yield* scenario === "setup marker write failure"
        ? retry
        : retry.pipe(Effect.provide(Layer.fresh(layerRestore)));
    }).pipe(Effect.provide(layerTest)),
);
