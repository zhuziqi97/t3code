import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import {
  buildHomeProjectScopes,
  machineProjectFolders,
  projectFolderEnvironmentLabels,
} from "./homeThreadList";
import { makeThreadShellFixture } from "../../test-fixtures";
import { buildThreadListItems } from "@t3tools/client-runtime/state/thread-list";

function makeProject(
  input: Partial<EnvironmentProject> & Pick<EnvironmentProject, "environmentId" | "id" | "title">,
): EnvironmentProject {
  return {
    workspaceRoot: `/workspaces/${input.id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    ...input,
  };
}

function makeThread(
  input: Partial<EnvironmentThreadShell> &
    Pick<EnvironmentThreadShell, "environmentId" | "id" | "projectId" | "title">,
): EnvironmentThreadShell {
  return makeThreadShellFixture({
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    archivedAt: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    ...input,
  });
}

describe("home project scopes", () => {
  it("filters threads across both scratch hosts while retaining the selected environment boundary", () => {
    const localEnvironmentId = EnvironmentId.make("local");
    const remoteEnvironmentId = EnvironmentId.make("remote");
    const projects = [
      makeProject({
        environmentId: localEnvironmentId,
        id: ProjectId.make("scratch-local"),
        title: "No project",
        workspaceRoot: "/local/scratch",
        isScratch: true,
      }),
      makeProject({
        environmentId: remoteEnvironmentId,
        id: ProjectId.make("scratch-remote"),
        title: "No project",
        workspaceRoot: "/remote/scratch",
        isScratch: true,
      }),
      makeProject({
        environmentId: remoteEnvironmentId,
        id: ProjectId.make("ordinary"),
        title: "No project",
      }),
    ];
    const threads = projects.map((project) =>
      makeThread({
        environmentId: project.environmentId,
        projectId: project.id,
        id: ThreadId.make(`thread-${project.id}`),
        title: project.id,
      }),
    );
    const scopes = buildHomeProjectScopes({
      projects,
      environmentId: null,
      projectGroupingMode: "separate",
    });
    expect(scopes).toHaveLength(2);
    const scratchScope = scopes.find((scope) => scope.representative.isScratch)!;
    const filtered = buildThreadListItems({
      threads,
      environmentId: null,
      projectRefs: scratchScope.projectRefs,
      searchQuery: "",
      now: "2026-06-01T00:00:00.000Z",
    });
    expect(filtered.items.map((item) => item.thread.id).sort()).toEqual(
      threads
        .slice(0, 2)
        .map((thread) => thread.id)
        .sort(),
    );
    const remoteScopes = buildHomeProjectScopes({
      projects,
      environmentId: remoteEnvironmentId,
      projectGroupingMode: "separate",
    });
    const remoteScratch = remoteScopes.find((scope) => scope.representative.isScratch)!;
    expect(remoteScratch.key).toBe(scratchScope.key);
    expect(remoteScratch.projectRefs).toEqual([
      { environmentId: remoteEnvironmentId, projectId: projects[1]!.id },
    ]);
    expect(
      buildThreadListItems({
        threads,
        environmentId: remoteEnvironmentId,
        projectRefs: remoteScratch.projectRefs,
        searchQuery: "",
        now: "2026-06-01T00:00:00.000Z",
      }).items.map((item) => item.thread.id),
    ).toEqual([threads[1]!.id]);
  });

  it("does not merge unrelated repositories that share a title", () => {
    const environmentId = EnvironmentId.make("environment-1");
    const projects = ["one", "two"].map((name) =>
      makeProject({
        environmentId,
        id: ProjectId.make(`project-${name}`),
        title: "app",
        repositoryIdentity: {
          canonicalKey: `github.com/example/${name}`,
          locator: {
            source: "git-remote" as const,
            remoteName: "origin",
            remoteUrl: `git@github.com:example/${name}.git`,
          },
        },
      }),
    );

    expect(
      buildHomeProjectScopes({
        projects,
        environmentId: null,
        projectGroupingMode: "repository",
      }),
    ).toHaveLength(2);
  });
});

describe("project folder environment labels", () => {
  it("qualifies visible cross-computer names and shows all computers in a merged folder", () => {
    const alpha = EnvironmentId.make("alpha");
    const beta = EnvironmentId.make("beta");
    const scopes = buildHomeProjectScopes({
      projects: [
        makeProject({ id: ProjectId.make("app-a"), title: "Shared project", environmentId: alpha }),
        makeProject({ id: ProjectId.make("app-b"), title: "Shared project", environmentId: beta }),
        makeProject({ id: ProjectId.make("local"), title: "Local project", environmentId: alpha }),
      ],
      environmentId: null,
      projectGroupingMode: "separate",
    });
    const shared = scopes.filter((scope) => scope.title === "Shared project");
    const scopeByKey = new Map(scopes.map((scope) => [scope.key, scope]));
    const names = new Map([
      [alpha, "C3 QA Runner A"],
      [beta, "C3 QA Runner B"],
    ]);
    expect(projectFolderEnvironmentLabels(scopes, scopeByKey, names)).toEqual(
      new Map(shared.map((scope) => [scope.key, names.get(scope.representative.environmentId)])),
    );
    expect(projectFolderEnvironmentLabels(shared.slice(0, 1), scopeByKey, names).size).toBe(0);

    const merged = {
      ...shared[0]!,
      key: "merged",
      projectRefs: shared.flatMap((scope) => scope.projectRefs),
    };
    const visible = [merged, ...shared.slice(1)];
    const visibleByKey = new Map(visible.map((scope) => [scope.key, scope]));
    const mergedLabel = shared
      .map((scope) => names.get(scope.representative.environmentId))
      .join(" · ");
    expect(projectFolderEnvironmentLabels(visible, visibleByKey, names).get(merged.key)).toBe(
      mergedLabel,
    );
    expect(
      projectFolderEnvironmentLabels(
        visible,
        visibleByKey,
        new Map([[beta, "C3 QA Runner B"]]),
      ).has(merged.key),
    ).toBe(false);
  });
});

it("keeps the same repository and project ID on three computers independently addressable", () => {
  const machines = ["a", "b", "c"].map((name) => ({ environmentId: EnvironmentId.make(name) }));
  const projects = machines.map(({ environmentId }) =>
    makeProject({
      environmentId,
      id: ProjectId.make("app"),
      title: "app",
      repositoryIdentity: {
        canonicalKey: "github.com/example/app",
        locator: {
          source: "git-remote",
          remoteName: "origin",
          remoteUrl: "git@github.com:example/app.git",
        },
      },
    }),
  );
  const scopes = buildHomeProjectScopes({
    projects,
    environmentId: null,
    projectGroupingMode: "repository",
  });
  expect(scopes).toHaveLength(1);
  const threads = projects.map((project) =>
    makeThread({
      environmentId: project.environmentId,
      projectId: project.id,
      id: ThreadId.make("thread"),
      title: "demo",
    }),
  );
  const visible = (collapsedKeys: Set<string>, searchQuery = "", pinB = false) => {
    const { groups } = machineProjectFolders(scopes, machines, null, false, collapsedKeys);
    return buildThreadListItems({
      threads: pinB
        ? threads.map((thread) =>
            thread.environmentId === "b" ? { ...thread, pinnedAt: thread.createdAt } : thread,
          )
        : threads,
      environmentId: null,
      searchQuery,
      now: "2026-06-01T00:00:00.000Z",
      projectFolders: { groups, collapsedKeys, pagesByKey: new Map() },
    })
      .items.map((item) => item.thread.environmentId)
      .sort();
  };
  const collapsed = new Set(["machine:b"]);
  expect(visible(collapsed)).toEqual(["a", "c"]);
  expect(visible(collapsed, "", true)).toEqual(["a", "b", "c"]);
  expect(visible(collapsed, "demo")).toEqual(["a", "b", "c"]);
  expect(visible(new Set())).toEqual(["a", "b", "c"]);
  const selected = machineProjectFolders(
    scopes,
    machines,
    EnvironmentId.make("b"),
    true,
    new Set(),
  );
  expect([...selected.headers.keys()]).toEqual(["machine:b"]);
  expect([...selected.scopeByKey.values()].map((scope) => scope.projects)).toEqual([[projects[1]]]);
});
